package io.github.pocketdesk

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.security.KeyStore
import java.text.DateFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import org.json.JSONArray
import org.json.JSONObject

/**
 * Reminder emails, sent by the phone itself over SMTP with SSL (Gmail with an app password by
 * default), so they go out even when the PC is off. Emails wait in a queue and a JobScheduler job
 * sends them as soon as the phone has internet.
 */
object Mailer {
    private const val JOB_ID = 4207
    private const val QUEUE = "mailQueue"
    private const val SETTINGS = "mail"

    private fun prefs(c: Context) = c.getSharedPreferences("pocketdesk", Context.MODE_PRIVATE)

    // ------------------------------------------------------------ settings
    /** {to, from, host, port, hasPassword} — the password itself never leaves this object. */
    fun settings(c: Context): JSONObject {
        val s = runCatching { JSONObject(prefs(c).getString(SETTINGS, "{}")!!) }.getOrDefault(JSONObject())
        return JSONObject()
            .put("to", s.optString("to"))
            .put("from", s.optString("from"))
            .put("host", s.optString("host", "smtp.gmail.com"))
            .put("port", s.optInt("port", 465))
            .put("hasPassword", s.optString("pass").isNotEmpty())
    }

    /** Save settings from the page. An empty password keeps the saved one. Returns an error or "". */
    fun saveSettings(c: Context, input: JSONObject): String {
        val email = Regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$")
        val to = input.optString("to").trim()
        val from = input.optString("from").trim()
        if (!email.matches(to)) return "Enter the address to send reminders to"
        if (!email.matches(from)) return "Enter the address to send from"
        val old = runCatching { JSONObject(prefs(c).getString(SETTINGS, "{}")!!) }.getOrDefault(JSONObject())
        val pass = input.optString("pass").replace(" ", "")
        val stored = if (pass.isNotEmpty()) Secret.encrypt(pass) else old.optString("pass")
        if (stored.isEmpty()) return "Enter the app password"
        val host = input.optString("host").trim().ifEmpty { "smtp.gmail.com" }
        val port = input.optInt("port", 465).takeIf { it in 1..65535 } ?: 465
        prefs(c).edit().putString(
            SETTINGS,
            JSONObject().put("to", to).put("from", from).put("pass", stored).put("host", host).put("port", port).toString(),
        ).apply()
        return ""
    }

    private class Account(val to: String, val from: String, val pass: String, val host: String, val port: Int)

    private fun account(c: Context): Account? {
        val s = runCatching { JSONObject(prefs(c).getString(SETTINGS, "{}")!!) }.getOrNull() ?: return null
        val pass = runCatching { Secret.decrypt(s.optString("pass")) }.getOrNull() ?: return null
        if (s.optString("to").isEmpty() || s.optString("from").isEmpty() || pass.isEmpty()) return null
        return Account(s.optString("to"), s.optString("from"), pass, s.optString("host", "smtp.gmail.com"), s.optInt("port", 465))
    }

    // ------------------------------------------------------------ queue
    @Synchronized
    private fun readQueue(c: Context): MutableList<JSONObject> {
        val arr = runCatching { JSONArray(prefs(c).getString(QUEUE, "[]")) }.getOrDefault(JSONArray())
        return (0 until arr.length()).map { arr.getJSONObject(it) }.toMutableList()
    }

    @Synchronized
    private fun writeQueue(c: Context, q: List<JSONObject>) {
        prefs(c).edit().putString(QUEUE, JSONArray(q).toString()).apply()
    }

    /** Queue the email for a reminder that just rang, and send it as soon as there is internet. */
    fun queue(c: Context, r: JSONObject) {
        val time = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(r.optLong("at")))
        val text = r.optString("text")
        val q = readQueue(c)
        q.add(JSONObject().put("subject", "⏰ $text").put("body", "$text\n\n$time\n\n— PocketDesk reminder"))
        writeQueue(c, q)
        retryLater(c)
    }

    /** Ask JobScheduler to run [MailJob] when the phone is online (right away if it already is). */
    fun retryLater(c: Context) {
        if (readQueue(c).isEmpty()) return
        val job = JobInfo.Builder(JOB_ID, ComponentName(c, MailJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setBackoffCriteria(30_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
            .setPersisted(true)
            .build()
        c.getSystemService(JobScheduler::class.java).schedule(job)
    }

    /** Send everything queued. Returns true when something is still waiting (try again later). */
    fun flush(c: Context): Boolean {
        val acc = account(c) ?: return false // no settings: nothing we can do, drop silently below
        val q = readQueue(c)
        val left = mutableListOf<JSONObject>()
        for (m in q) {
            try {
                send(acc, m.optString("subject"), m.optString("body"))
            } catch (e: Exception) {
                left.add(m)
            }
        }
        writeQueue(c, left)
        return left.isNotEmpty()
    }

    /** The page's "Send test" button. */
    fun test(c: Context): String {
        val acc = account(c) ?: return "Save the email settings first"
        return try {
            send(acc, "PocketDesk test ✔", "Reminder emails from your phone work.\n\n— PocketDesk")
            ""
        } catch (e: Exception) {
            e.message ?: e.toString()
        }
    }

    // ------------------------------------------------------------ SMTP over SSL
    private fun b64(s: String) = Base64.encodeToString(s.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)

    private fun send(a: Account, subject: String, body: String) {
        val sock = SSLSocketFactory.getDefault().createSocket(a.host, a.port) as SSLSocket
        sock.soTimeout = 20_000
        sock.use { s ->
            s.startHandshake()
            // SSLSocket doesn't check the host name by itself.
            if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(a.host, s.session)) {
                throw IOException("The mail server's certificate doesn't match ${a.host}")
            }
            val reader = BufferedReader(InputStreamReader(s.inputStream, Charsets.UTF_8))
            val writer = OutputStreamWriter(s.outputStream, Charsets.UTF_8)
            fun expect(code: Int) {
                var line: String
                do {
                    line = reader.readLine() ?: throw IOException("The mail server closed the connection")
                } while (line.length > 3 && line[3] == '-')
                if (!line.startsWith(code.toString())) {
                    throw IOException(
                        if (line.startsWith("535")) "Wrong email or app password" else "Mail server: $line",
                    )
                }
            }
            fun cmd(line: String, code: Int) {
                writer.write(line + "\r\n")
                writer.flush()
                expect(code)
            }
            expect(220)
            cmd("EHLO pocketdesk", 250)
            cmd("AUTH LOGIN", 334)
            cmd(b64(a.from), 334)
            cmd(b64(a.pass), 235)
            cmd("MAIL FROM:<${a.from}>", 250)
            cmd("RCPT TO:<${a.to}>", 250)
            cmd("DATA", 354)
            val date = SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss Z", Locale.US).format(Date())
            val encoded = Base64.encodeToString(body.toByteArray(Charsets.UTF_8), Base64.DEFAULT).replace("\n", "\r\n")
            val msg = buildString {
                append("From: PocketDesk <${a.from}>\r\n")
                append("To: <${a.to}>\r\n")
                append("Subject: =?UTF-8?B?${b64(subject)}?=\r\n")
                append("Date: $date\r\n")
                append("Message-ID: <${System.currentTimeMillis()}.${(Math.random() * 1e9).toLong()}@pocketdesk>\r\n")
                append("MIME-Version: 1.0\r\n")
                append("Content-Type: text/plain; charset=UTF-8\r\n")
                append("Content-Transfer-Encoding: base64\r\n\r\n")
                append(encoded.trimEnd())
                append("\r\n.")
            }
            cmd(msg, 250)
            runCatching { cmd("QUIT", 221) }
        }
    }
}

/** Sends queued reminder emails once the phone is online. */
class MailJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        Thread {
            val again = runCatching { Mailer.flush(this) }.getOrDefault(true)
            jobFinished(params, again)
        }.start()
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean = true
}

/** The mail password, encrypted with a key that never leaves the Android Keystore. */
object Secret {
    private const val ALIAS = "pocketdesk-mail"

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build(),
        )
        return gen.generateKey()
    }

    fun encrypt(plain: String): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key())
        val out = c.iv + c.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(out, Base64.NO_WRAP)
    }

    fun decrypt(stored: String): String {
        if (stored.isEmpty()) return ""
        val all = Base64.decode(stored, Base64.NO_WRAP)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, all, 0, 12))
        return String(c.doFinal(all, 12, all.size - 12), Charsets.UTF_8)
    }
}
