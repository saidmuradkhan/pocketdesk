package io.github.pocketdesk

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream
import java.io.IOException
import android.content.ActivityNotFoundException
import android.content.pm.PackageManager
import android.provider.Settings
import android.speech.RecognizerIntent
import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.MediaStore
import android.util.Base64
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONArray
import org.json.JSONObject

/**
 * PocketDesk for Android: a full-screen shell around the phone page that the desktop app serves.
 *
 * Scan the pairing QR code once; after that the app opens straight into your computer's page.
 * Compared with a browser tab it keeps the screen on, hides the system bars, vibrates on taps,
 * can switch orientation from a button, and handles file uploads and downloads.
 */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var lastError = ""

    private val prefs by lazy { getSharedPreferences("pocketdesk", Context.MODE_PRIVATE) }
    private var ble: BleLink? = null
    private var wantBluetooth = false // waiting for a permission or for Bluetooth to be turned on
    private var wantPairing = false // …and then pair (first time) instead of connecting
    private var pair: BlePair? = null
    private var savedUrl: String?
        get() = prefs.getString("url", null)
        set(v) = prefs.edit().putString("url", v).apply()

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        web = WebView(this)
        setContentView(web)
        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            userAgentString = "$userAgentString PocketDeskApp/${appVersion()}"
        }
        web.setBackgroundColor(0xFF0B0D12.toInt())
        web.addJavascriptInterface(Bridge(), "PocketDeskApp")
        web.webViewClient = Client()
        web.webChromeClient = Chrome()
        web.setDownloadListener { url, _, contentDisposition, mimeType, _ ->
            download(url, contentDisposition, mimeType)
        }

        val url = savedUrl
        when {
            prefs.getString("conn", "wifi") == "bt" && pairingToken() != null && bluetoothReady() -> enterBluetooth()
            url != null -> web.loadUrl(url)
            else -> showStart()
        }
        checkForUpdate()
    }

    override fun onDestroy() {
        ble?.stop()
        ble = null
        pair?.stop()
        pair = null
        super.onDestroy()
    }

    // ------------------------------------------------------------ Bluetooth
    // Over Bluetooth there is no PC to load the page from, so the app shows the copy bundled in
    // assets/web (served as https://app.pocketdesk/ by shouldInterceptRequest) and BleLink carries
    // the messages. The page encrypts them with the pairing code before they reach BleLink.

    /** The pairing code from the saved QR link. */
    private fun pairingToken(): String? =
        savedUrl?.let { Regex("[#&]t=([\\w-]+)").find(it)?.groupValues?.get(1) }

    private fun btPermissions(): Array<String> =
        if (Build.VERSION.SDK_INT >= 31) {
            arrayOf(Manifest.permission.BLUETOOTH_ADVERTISE, Manifest.permission.BLUETOOTH_CONNECT)
        } else {
            emptyArray()
        }

    private fun bluetoothReady(): Boolean =
        btPermissions().all { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED } &&
            getSystemService(BluetoothManager::class.java)?.adapter?.isEnabled == true

    private fun hasBluetoothLe(): Boolean =
        packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE) &&
            getSystemService(BluetoothManager::class.java)?.adapter != null

    /** Ask for what's missing (permission, Bluetooth on), then switch. */
    @SuppressLint("MissingPermission") // the permissions are requested just above the calls that need them
    private fun useBluetooth(on: Boolean, pairFirst: Boolean = false) {
        if (!on) return leaveBluetooth()
        if (!pairFirst && pairingToken() == null) return useBluetooth(true, pairFirst = true)
        wantBluetooth = true
        wantPairing = pairFirst
        val missing = btPermissions().filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty()) return requestPermissions(missing.toTypedArray(), BT_PERMS)
        val adapter = getSystemService(BluetoothManager::class.java)?.adapter
            ?: return showStart("This phone has no Bluetooth.")
        if (!adapter.isEnabled) {
            @Suppress("DEPRECATION")
            return runCatching { startActivityForResult(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE), BT_ENABLE) }
                .getOrElse { showStart("Turn on Bluetooth, then try again.") }
        }
        wantBluetooth = false
        if (wantPairing) startPairing() else enterBluetooth()
    }

    // ------------------------------------------------------------ first pairing over Bluetooth
    private fun startPairing() {
        pair?.stop()
        val p = BlePair(this, { ev -> emit("pd-pair", ev) }) { payload -> onPaired(payload) }
        pair = p
        p.start()
    }

    private fun stopPairing() {
        pair?.stop()
        pair = null
    }

    /** The PC sent its pairing code: remember it like a scanned QR link, then connect over Bluetooth. */
    private fun onPaired(payload: JSONObject) {
        val token = payload.optString("token")
        val lan = payload.optString("lan")
        runOnUiThread {
            savedUrl = if (lan.startsWith("http") && lan.contains("#t=")) lan else "http://pocketdesk.invalid/#t=$token"
            // Give the last message to the PC a moment to go out before closing the pairing link.
            web.postDelayed({
                stopPairing()
                enterBluetooth()
            }, 1500)
        }
    }

    private fun enterBluetooth() {
        val token = pairingToken() ?: return
        prefs.edit().putString("conn", "bt").apply()
        ble?.stop()
        val link = BleLink(this, BleLink.serviceUuid(token)) { ev -> emit("pd-bt", ev) }
        ble = link
        web.loadUrl("https://$APP_HOST/index.html#t=$token&b=1")
        link.start()
    }

    private fun leaveBluetooth() {
        ble?.stop()
        ble = null
        prefs.edit().putString("conn", "wifi").apply()
        savedUrl?.let { web.loadUrl(it) } ?: showStart()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode != BT_PERMS || !wantBluetooth) return
        if (results.isNotEmpty() && results.all { it == PackageManager.PERMISSION_GRANTED }) {
            useBluetooth(true, wantPairing)
        } else {
            wantBluetooth = false
            Toast.makeText(this, "PocketDesk needs the Nearby devices permission for Bluetooth", Toast.LENGTH_LONG).show()
        }
    }

    /** Serve the bundled page (assets/web) at https://app.pocketdesk/. */
    private fun bundled(request: WebResourceRequest): WebResourceResponse? {
        if (request.url.host != APP_HOST) return null
        val path = (request.url.path ?: "").trimStart('/').ifEmpty { "index.html" }
        if (path.contains("..")) return null
        val type = when (path.substringAfterLast('.', "")) {
            "html" -> "text/html"
            "js", "mjs" -> "text/javascript"
            "css" -> "text/css"
            "png" -> "image/png"
            "svg" -> "image/svg+xml"
            "ico" -> "image/x-icon"
            "json", "webmanifest" -> "application/manifest+json"
            "woff2" -> "font/woff2"
            else -> "application/octet-stream"
        }
        return try {
            val text = type.startsWith("text/") || type.endsWith("json") || type.endsWith("xml")
            WebResourceResponse(type, if (text) "utf-8" else null, assets.open("web/$path"))
        } catch (e: IOException) {
            WebResourceResponse("text/plain", "utf-8", 404, "Not found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        }
    }

    // ------------------------------------------------------------------ app updates
    // The phone page itself comes from the PC, so it updates with the desktop app. This only
    // updates the app shell: look at the latest GitHub release (at most every 30 minutes, when the app
    // starts or comes back to the screen) and offer it.
    private fun checkForUpdate() {
        val now = System.currentTimeMillis()
        if (now - prefs.getLong("updChecked", 0) < 30 * 60_000L) return
        prefs.edit().putLong("updChecked", now).apply()
        Thread {
            try {
                val conn = URL(RELEASES_API).openConnection() as HttpURLConnection
                conn.connectTimeout = 8000
                conn.readTimeout = 8000
                conn.setRequestProperty("Accept", "application/vnd.github+json")
                val json = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
                val version = json.getString("tag_name").removePrefix("v")
                if (!isNewer(version, appVersion()) || prefs.getString("updSkip", "") == version) return@Thread
                val assets = json.getJSONArray("assets")
                var apk: String? = null
                for (i in 0 until assets.length()) {
                    val a = assets.getJSONObject(i)
                    if (a.getString("name").endsWith(".apk")) apk = a.getString("browser_download_url")
                }
                val link = apk ?: return@Thread
                runOnUiThread { if (!isFinishing) askToUpdate(version, link) }
            } catch (_: Exception) {
                // Offline or GitHub unreachable: try again later.
            }
        }.start()
    }

    private fun isNewer(a: String, b: String): Boolean {
        val x = a.split('.').map { it.toIntOrNull() ?: 0 }
        val y = b.split('.').map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(x.size, y.size)) {
            val d = x.getOrElse(i) { 0 } - y.getOrElse(i) { 0 }
            if (d != 0) return d > 0
        }
        return false
    }

    private fun askToUpdate(version: String, url: String) {
        AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle("Update available")
            .setMessage("PocketDesk $version is available. It downloads in the background, then Android asks you to install it.")
            .setPositiveButton("Update") { _, _ -> downloadUpdate(version, url) }
            .setNegativeButton("Later", null)
            .setNeutralButton("Skip this version") { _, _ -> prefs.edit().putString("updSkip", version).apply() }
            .show()
    }

    private fun downloadUpdate(version: String, url: String) {
        val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        val req = DownloadManager.Request(Uri.parse(url))
            .setTitle("PocketDesk $version")
            .setMimeType(APK_TYPE)
            .setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, "PocketDesk-$version.apk")
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        val id = dm.enqueue(req)
        Toast.makeText(this, "Downloading the update…", Toast.LENGTH_SHORT).show()
        val done = object : BroadcastReceiver() {
            override fun onReceive(c: Context, intent: Intent) {
                if (intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1) != id) return
                unregisterReceiver(this)
                val uri = dm.getUriForDownloadedFile(id)
                if (uri == null) {
                    Toast.makeText(c, "The update couldn't be downloaded", Toast.LENGTH_LONG).show()
                    return
                }
                // Android asks the user to allow installs from PocketDesk the first time.
                startActivity(
                    Intent(Intent.ACTION_VIEW)
                        .setDataAndType(uri, APK_TYPE)
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            }
        }
        val filter = IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE)
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(done, filter, Context.RECEIVER_EXPORTED)
        else @Suppress("UnspecifiedRegisterReceiverFlag") registerReceiver(done, filter)
    }

    override fun onResume() {
        super.onResume()
        // The app usually stays open in the background, so check again when it comes back.
        checkForUpdate()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    private fun hideSystemBars() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.insetsController?.let {
                it.hide(WindowInsets.Type.systemBars())
                it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = (View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN)
        }
    }

    private fun showStart(error: String = "") {
        lastError = error
        web.loadUrl("file:///android_asset/start.html")
    }

    private fun appVersion(): String =
        packageManager.getPackageInfo(packageName, 0).versionName ?: ""

    // ------------------------------------------------------------ pairing
    private fun scan() {
        val options = GmsBarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
            .enableAutoZoom()
            .build()
        GmsBarcodeScanning.getClient(this, options).startScan()
            .addOnSuccessListener { open(it.rawValue ?: "") }
            .addOnFailureListener {
                showStart("The QR scanner isn't available on this phone (${it.message}). Type the address instead.")
            }
    }

    /** Accept PocketDesk pairing links (Wi-Fi or relay) and remember them. */
    private fun open(raw: String) {
        val url = raw.trim().let { if (it.matches(Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://.*"))) it else "http://$it" }
        val uri = Uri.parse(url)
        if (uri.scheme !in listOf("http", "https") || uri.host.isNullOrEmpty()) {
            showStart("That isn't a PocketDesk address. Scan the QR code shown in PocketDesk on your computer.")
            return
        }
        savedUrl = url
        lastError = ""
        web.loadUrl(url)
    }

    private fun sameSite(url: String): Boolean {
        val pc = savedUrl?.let { Uri.parse(it) } ?: return false
        val u = Uri.parse(url)
        return u.host == pc.host && u.port == pc.port && u.scheme == pc.scheme
    }

    // ------------------------------------------------------------ web view
    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url.toString()
            if (url.startsWith("file:///android_asset/") || sameSite(url) || request.url.host == APP_HOST) return false
            // Anything else (GitHub, the weather site…) opens in the phone's browser.
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, request.url)) }
            return true
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            bundled(request)

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame || !sameSite(request.url.toString())) return
            showStart(
                "Can't reach your computer at ${request.url.host}. Check that PocketDesk is running " +
                    "and the phone is on the same Wi-Fi, then try again, or connect over Bluetooth."
            )
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onShowFileChooser(
            view: WebView,
            callback: ValueCallback<Array<Uri>>,
            params: FileChooserParams,
        ): Boolean {
            fileCallback?.onReceiveValue(null)
            fileCallback = callback
            return try {
                @Suppress("DEPRECATION")
                startActivityForResult(params.createIntent(), PICK_FILES)
                true
            } catch (e: Exception) {
                fileCallback = null
                false
            }
        }
    }

    // The AndroidX activity-result API would add dependencies; the platform callback is enough here.
    @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == PICK_FILES) {
            fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data))
            fileCallback = null
            return
        }
        if (requestCode == BT_ENABLE) {
            if (wantBluetooth && resultCode == RESULT_OK) useBluetooth(true, wantPairing) else wantBluetooth = false
            return
        }
        if (requestCode == VOICE) {
            val text = data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
            emit("pd-voice", if (text != null) JSONObject().put("text", text) else JSONObject())
            return
        }
        super.onActivityResult(requestCode, resultCode, data)
    }

    @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
    override fun onBackPressed() {
        // Keep the connection alive in the background instead of closing the app.
        if (savedUrl != null && web.url?.startsWith("file:") != true) {
            moveTaskToBack(true)
        } else {
            super.onBackPressed()
        }
    }

    // ------------------------------------------------------------ downloads
    private fun download(url: String, contentDisposition: String?, mimeType: String?) {
        if (!url.startsWith("http")) return // blob: downloads go through Bridge.saveFile
        val name = URLUtil.guessFileName(url, contentDisposition, mimeType)
        try {
            val req = DownloadManager.Request(Uri.parse(url))
                .setTitle(name)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
            (getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).enqueue(req)
            Toast.makeText(this, "Downloading $name", Toast.LENGTH_SHORT).show()
        } catch (e: Exception) {
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
        }
    }

    /** Save bytes from the page (files received through the internet relay) into Downloads. */
    private fun saveBytes(name: String, bytes: ByteArray): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return false
        contentResolver.openOutputStream(uri)?.use { it.write(bytes) } ?: return false
        values.clear()
        values.put(MediaStore.Downloads.IS_PENDING, 0)
        contentResolver.update(uri, values, null, null)
        return true
    }

    // ------------------------------------------------------------ bridge for the page
    /** window.PocketDeskApp in the page. Methods run on a background thread. */
    private inner class Bridge {
        @JavascriptInterface fun version(): String = appVersion()

        @JavascriptInterface fun lastError(): String = lastError

        @JavascriptInterface fun hasPairing(): Boolean = savedUrl != null

        @JavascriptInterface fun scan() = runOnUiThread { this@MainActivity.scan() }

        @JavascriptInterface fun open(url: String) = runOnUiThread { this@MainActivity.open(url) }

        @JavascriptInterface fun reconnect() = runOnUiThread { savedUrl?.let { web.loadUrl(it) } }

        /** Unpair: forget the computer and go back to the scan screen. */
        @JavascriptInterface fun forget() = runOnUiThread {
            savedUrl = null
            showStart()
        }

        @JavascriptInterface fun vibrate(ms: Int) {
            val v = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return
            val len = ms.coerceIn(1, 1000).toLong()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                v.vibrate(VibrationEffect.createOneShot(len, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION") v.vibrate(len)
            }
        }

        /** "portrait", "landscape" or "auto". */
        @JavascriptInterface fun setOrientation(mode: String) = runOnUiThread {
            requestedOrientation = when (mode) {
                "portrait" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
                "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                else -> ActivityInfo.SCREEN_ORIENTATION_FULL_USER
            }
        }

        @JavascriptInterface fun saveFile(name: String, base64: String): Boolean {
            val safe = name.replace(Regex("[\\\\/:*?\"<>|]"), "_").take(150).ifBlank { "file" }
            val ok = runCatching { saveBytes(safe, Base64.decode(base64, Base64.DEFAULT)) }.getOrDefault(false)
            runOnUiThread {
                Toast.makeText(
                    this@MainActivity,
                    if (ok) "Saved $safe to Downloads" else "Couldn't save $safe",
                    Toast.LENGTH_SHORT,
                ).show()
            }
            return ok
        }

        @JavascriptInterface fun openExternal(url: String) = runOnUiThread {
            if (url.startsWith("https://")) runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
        }

        // -------------------------------------------------------- reminders
        /** Speech to text with the phone's recognizer; the result comes back as a 'pd-voice' event. */
        @JavascriptInterface fun listen(lang: String) = runOnUiThread { this@MainActivity.listen(lang) }

        @JavascriptInterface fun reminders(): String = JSONArray(Reminders.all(this@MainActivity)).toString()

        @JavascriptInterface fun saveReminder(json: String): String {
            val err = runCatching { Reminders.save(this@MainActivity, JSONObject(json)) }.getOrElse { it.message ?: "Invalid reminder" }
            if (err.isEmpty()) runOnUiThread { askAlarmPermissions() }
            return err
        }

        @JavascriptInterface fun deleteReminder(id: String) = Reminders.remove(this@MainActivity, id)

        @JavascriptInterface fun mailSettings(): String = Mailer.settings(this@MainActivity).toString()

        @JavascriptInterface fun setMailSettings(json: String): String {
            val err = runCatching { Mailer.saveSettings(this@MainActivity, JSONObject(json)) }.getOrElse { it.message ?: "Invalid settings" }
            if (err.isEmpty()) Mailer.retryLater(this@MainActivity)
            return err
        }

        @JavascriptInterface fun testMail() {
            Thread {
                val err = Mailer.test(this@MainActivity)
                emit("pd-mail", JSONObject().put("ok", err.isEmpty()).put("text", err))
            }.start()
        }

        /** What Android would stop the alarm from doing: {notifications, exact, fullScreen}. */
        @JavascriptInterface fun alarmStatus(): String {
            val nm = getSystemService(NotificationManager::class.java)
            return JSONObject()
                .put("notifications", nm.areNotificationsEnabled())
                .put("exact", Reminders.exactAllowed(this@MainActivity))
                .put("fullScreen", Build.VERSION.SDK_INT < 34 || nm.canUseFullScreenIntent())
                .toString()
        }

        @JavascriptInterface fun fixAlarm(what: String) = runOnUiThread { this@MainActivity.fixAlarm(what) }

        // -------------------------------------------------------- Bluetooth
        @JavascriptInterface fun hasBluetooth(): Boolean = hasBluetoothLe()

        @JavascriptInterface fun useBluetooth(on: Boolean) = runOnUiThread { this@MainActivity.useBluetooth(on) }

        /** First pairing over Bluetooth (start page); progress arrives as 'pd-pair' events. */
        @JavascriptInterface fun pairBluetooth() = runOnUiThread { this@MainActivity.useBluetooth(true, pairFirst = true) }

        @JavascriptInterface fun cancelPairBluetooth() = runOnUiThread { stopPairing() }

        /** An encrypted message from the page to the PC. */
        @JavascriptInterface fun btSend(payload: String) {
            ble?.send(payload)
        }

        /** "waiting", "online", "error" or "off", for a page that just loaded. */
        @JavascriptInterface fun btState(): String = ble?.state ?: "off"
    }

    // ------------------------------------------------------------ reminders
    private fun emit(event: String, detail: JSONObject) = runOnUiThread {
        web.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent(${JSONObject.quote(event)},{detail:$detail}))",
            null,
        )
    }

    private fun listen(lang: String) {
        val i = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, lang)
            .putExtra(RecognizerIntent.EXTRA_PROMPT, "Say your reminder")
        try {
            @Suppress("DEPRECATION")
            startActivityForResult(i, VOICE)
        } catch (e: ActivityNotFoundException) {
            emit("pd-voice", JSONObject().put("error", "This phone has no speech recognition. Install the Google app."))
        }
    }

    /** Notifications (Android 13+) are needed for the alarm to ring; ask the first time a reminder is saved. */
    private fun askAlarmPermissions() {
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFY)
        }
        Alarm.ensureChannel(this)
    }

    private fun fixAlarm(what: String) {
        val pkg = Uri.parse("package:$packageName")
        val intent = when {
            what == "notifications" && Build.VERSION.SDK_INT >= 33 &&
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
                shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS) -> {
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFY)
                return
            }
            what == "notifications" && Build.VERSION.SDK_INT >= 26 ->
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            what == "exact" && Build.VERSION.SDK_INT >= 31 -> Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, pkg)
            what == "fullScreen" && Build.VERSION.SDK_INT >= 34 -> Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, pkg)
            else -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg)
        }
        runCatching { startActivity(intent) }
    }

    companion object {
        private const val PICK_FILES = 41
        private const val VOICE = 42
        private const val NOTIFY = 43
        private const val BT_PERMS = 44
        private const val BT_ENABLE = 45
        private const val APP_HOST = "app.pocketdesk"
    }
}

private const val RELEASES_API = "https://api.github.com/repos/saidmuradkhan/pocketdesk/releases/latest"
private const val APK_TYPE = "application/vnd.android.package-archive"
