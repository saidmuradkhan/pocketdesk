package io.github.pocketdesk

import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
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
        if (url != null) web.loadUrl(url) else showStart()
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
            if (url.startsWith("file:///android_asset/") || sameSite(url)) return false
            // Anything else (GitHub, the weather site…) opens in the phone's browser.
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, request.url)) }
            return true
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame || !sameSite(request.url.toString())) return
            showStart(
                "Can't reach your computer at ${request.url.host}. Check that PocketDesk is running " +
                    "and the phone is on the same Wi-Fi, then try again."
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
    }

    companion object {
        private const val PICK_FILES = 41
    }
}
