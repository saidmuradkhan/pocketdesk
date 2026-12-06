package io.github.pocketdesk

import android.content.Context
import android.os.Build
import android.provider.Settings
import android.util.Base64
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

/**
 * First-time pairing over Bluetooth (no Wi-Fi or internet for the QR code). The phone advertises
 * the fixed pairing service; the PC connects (see src/main/btpair.ts).
 *
 *  PC → phone  {"t":"pair1","pk":…}      PC's ECDH P-256 public key
 *  phone → PC  {"t":"pair2","pk":…,"name":…}
 *  both screens show the same 6-digit code; the user confirms it on the PC
 *  PC → phone  {"t":"pair3","box":…}     the pairing code, AES-GCM with a key from the ECDH secret
 *  phone → PC  {"t":"pair4","ok":true}
 *
 * Events for the start page: {state: waiting|online|error, text}, {code}, {paired: true}.
 */
class BlePair(
    private val ctx: Context,
    private val onEvent: (JSONObject) -> Unit,
    private val onPaired: (JSONObject) -> Unit,
) {
    companion object {
        val SERVICE: UUID = UUID.fromString("b7a1c0de-0000-4d50-8000-706f636b6574")
    }

    private val keys = PairCrypto.keyPair()
    private val phoneKey = PairCrypto.raw(keys.public as ECPublicKey)
    private var shared: ByteArray? = null
    private var done = false
    private val link = BleLink(ctx, SERVICE) { ev -> onLink(ev) }

    fun start() = link.start()

    fun stop() = link.stop()

    private fun b64(b: ByteArray) = Base64.encodeToString(b, Base64.NO_WRAP)

    private fun deviceName(): String =
        runCatching { Settings.Global.getString(ctx.contentResolver, "device_name") }.getOrNull()
            ?: "${Build.MANUFACTURER} ${Build.MODEL}"

    private fun onLink(ev: JSONObject) {
        if (ev.has("state") || ev.has("info")) {
            if (!done) onEvent(ev)
            return
        }
        val m = runCatching { JSONObject(ev.optString("data")) }.getOrNull() ?: return
        try {
            when (m.optString("t")) {
                "pair1" -> {
                    val pcKey = Base64.decode(m.getString("pk"), Base64.NO_WRAP)
                    val s = PairCrypto.shared(keys, pcKey)
                    shared = s
                    link.send(JSONObject().put("t", "pair2").put("pk", b64(phoneKey)).put("name", deviceName()).toString())
                    onEvent(JSONObject().put("code", PairCrypto.code(s, pcKey, phoneKey)))
                }
                "pair3" -> {
                    val s = shared ?: return
                    val payload = JSONObject(PairCrypto.open(s, Base64.decode(m.getString("box"), Base64.NO_WRAP)))
                    if (payload.optString("token").isEmpty()) throw IllegalStateException("No pairing code received")
                    done = true
                    link.send(JSONObject().put("t", "pair4").put("ok", true).toString())
                    onEvent(JSONObject().put("paired", true).put("host", payload.optString("host")))
                    onPaired(payload)
                }
            }
        } catch (e: Exception) {
            onEvent(JSONObject().put("state", "error").put("text", "Pairing failed: ${e.message ?: e}"))
        }
    }
}

/** ECDH P-256 and the derivations shared with the PC (src/main/btpair.ts). */
object PairCrypto {
    fun keyPair(): KeyPair =
        KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()

    /** Uncompressed point: 0x04 ‖ X ‖ Y, 65 bytes (what Web Crypto exports as "raw"). */
    fun raw(pub: ECPublicKey): ByteArray {
        fun fixed(n: BigInteger): ByteArray {
            val b = n.toByteArray()
            return when {
                b.size == 32 -> b
                b.size > 32 -> b.copyOfRange(b.size - 32, b.size)
                else -> ByteArray(32 - b.size) + b
            }
        }
        return byteArrayOf(4) + fixed(pub.w.affineX) + fixed(pub.w.affineY)
    }

    fun shared(own: KeyPair, peerRaw: ByteArray): ByteArray {
        require(peerRaw.size == 65 && peerRaw[0] == 4.toByte()) { "invalid key" }
        val point = ECPoint(BigInteger(1, peerRaw.copyOfRange(1, 33)), BigInteger(1, peerRaw.copyOfRange(33, 65)))
        val peer = KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(point, (own.public as ECPublicKey).params))
        return KeyAgreement.getInstance("ECDH").run {
            init(own.private)
            doPhase(peer, true)
            generateSecret()
        }
    }

    private fun sha256(vararg parts: ByteArray): ByteArray =
        MessageDigest.getInstance("SHA-256").run {
            parts.forEach { update(it) }
            digest()
        }

    fun code(shared: ByteArray, pcKey: ByteArray, phoneKey: ByteArray): String {
        val h = sha256("pocketdesk/pair/v1".toByteArray(Charsets.UTF_8), shared, pcKey, phoneKey)
        val n = ((h[0].toLong() and 0xff) shl 24) or ((h[1].toLong() and 0xff) shl 16) or
            ((h[2].toLong() and 0xff) shl 8) or (h[3].toLong() and 0xff)
        return (n % 1_000_000).toString().padStart(6, '0')
    }

    /** box = iv(12) ‖ AES-GCM ciphertext; key = SHA-256("pocketdesk/pair/key/v1" ‖ secret). */
    fun open(shared: ByteArray, box: ByteArray): String {
        val key = sha256("pocketdesk/pair/key/v1".toByteArray(Charsets.UTF_8), shared)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, box, 0, 12))
        return String(c.doFinal(box, 12, box.size - 12), Charsets.UTF_8)
    }
}
