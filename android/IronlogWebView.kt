package de.ironlog.app   // ← an den Paketnamen deines Projekts anpassen

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.util.Base64
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject
import java.io.File

/**
 * IRONLOG in einer Android-WebView – mit allem, was eine WebView von sich aus NICHT kann:
 *
 *  1. Backup als Datei speichern   → Brücke window.IronlogNative.saveFile(...) + System-Dialog „Speichern unter“
 *  2. Kamera für den Barcode-Scanner → Freigabe von getUserMedia (onPermissionRequest) + Laufzeit-Berechtigung
 *  3. Dateien wählen (Backup laden, Samsung-Health-Import) → onShowFileChooser
 *  4. Zurück-Taste/-Geste (auch ab Android 16, wo onBackPressed() nicht mehr aufgerufen wird)
 *  5. Randlos-Darstellung (Pflicht ab Android 15): Inhalt bleibt neben Statusleiste, Navigationsleiste und Tastatur
 *
 * Einbau: Diese Datei ins Projekt kopieren (app/src/main/java/<paket>/), Paketnamen oben anpassen und in
 * AndroidManifest.xml diese Activity als Start-Activity eintragen (oder den Inhalt in deine MainActivity
 * übernehmen). Details: android/README.md
 *
 * Hinweis: Diese Datei wurde ohne Android-Studio geschrieben und nicht auf einem Gerät getestet.
 */
class IronlogWebView : AppCompatActivity() {

    private companion object {
        const val APP_HOST = "ethgg.github.io"
        const val APP_PATH = "/IRONLOG2/"
        const val APP_URL = "https://$APP_HOST$APP_PATH"
    }

    private lateinit var webView: WebView

    /** Gehört die Adresse zu IRONLOG? Nur dann gibt es Kamera, Brücke und Navigation in der App. */
    private fun isAppUrl(uri: Uri?): Boolean =
        uri != null && uri.scheme == "https" && uri.host == APP_HOST && (uri.path ?: "").startsWith(APP_PATH)

    private fun isAppOrigin(uri: Uri?): Boolean =
        uri != null && uri.scheme == "https" && uri.host == APP_HOST

    // --- 1. Datei speichern ----------------------------------------------------------------------
    // Der Inhalt liegt bis zum Schreiben in einer Datei im App-Cache – nicht nur im Speicher. So bleibt er erhalten,
    // wenn Android die Activity schließt, während der Dialog „Speichern unter“ offen ist (sonst: leere Datei).
    private val pendingFile: File get() = File(cacheDir, "pending-save.bin")

    private val createDocument = registerForActivityResult(
        ActivityResultContracts.CreateDocument("application/json")
    ) { uri: Uri? ->
        val file = pendingFile
        if (uri == null) {
            file.delete()
            reportSave(false, "abgebrochen")
            return@registerForActivityResult
        }
        try {
            if (!file.exists() || file.length() == 0L) throw IllegalStateException("Inhalt nicht mehr vorhanden")
            val out = contentResolver.openOutputStream(uri, "wt")
                ?: throw IllegalStateException("Datei konnte nicht geöffnet werden")
            out.use { target -> file.inputStream().use { it.copyTo(target) } }
            reportSave(true, displayName(uri))
        } catch (e: Exception) {
            // Keine leere oder halbe Datei zurücklassen, die wie ein gültiges Backup aussieht
            try { DocumentsContract.deleteDocument(contentResolver, uri) } catch (ignored: Exception) { }
            reportSave(false, "Speichern fehlgeschlagen: ${e.message ?: e.javaClass.simpleName}")
        } finally {
            file.delete()
        }
    }

    /** Lesbarer Dateiname („ironlog-backup-2026-12-01.json“) statt der internen Dokument-ID */
    private fun displayName(uri: Uri): String {
        try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val name = c.getString(0)
                    if (!name.isNullOrBlank()) return name
                }
            }
        } catch (ignored: Exception) { }
        return ""
    }

    private fun reportSave(ok: Boolean, info: String) {
        val js = "window.__ironlogNativeSaved && window.__ironlogNativeSaved($ok, ${JSONObject.quote(info)});"
        runOnUiThread { if (::webView.isInitialized) webView.evaluateJavascript(js, null) }
    }

    private fun startSave(filename: String, bytes: ByteArray) {
        try {
            pendingFile.writeBytes(bytes)
        } catch (e: Exception) {
            reportSave(false, "Zwischenspeichern fehlgeschlagen: ${e.message ?: e.javaClass.simpleName}")
            return
        }
        runOnUiThread {
            // Die Brücke ist in jeder geladenen Seite sichtbar – speichern darf nur IRONLOG selbst
            if (!isAppUrl(webView.url?.let(Uri::parse))) {
                pendingFile.delete()
                return@runOnUiThread
            }
            try {
                createDocument.launch(filename)
            } catch (e: ActivityNotFoundException) {
                pendingFile.delete()
                reportSave(false, "Auf diesem Gerät gibt es keine Datei-App für „Speichern unter“.")
            }
        }
    }

    /** Wird von IRONLOG aufgerufen: window.IronlogNative.saveFile(dateiname, mime, inhalt) */
    inner class Bridge {
        @JavascriptInterface
        fun saveFile(filename: String, mime: String, content: String) {
            startSave(filename, content.toByteArray(Charsets.UTF_8))
        }

        /** Für große Inhalte alternativ als Base64 */
        @JavascriptInterface
        fun saveFileBase64(filename: String, mime: String, base64: String) {
            val bytes = try {
                Base64.decode(base64, Base64.DEFAULT)
            } catch (e: IllegalArgumentException) {
                reportSave(false, "Inhalt ist kein gültiges Base64.")
                return
            }
            startSave(filename, bytes)
        }
    }

    // --- 2. Kamera ---------------------------------------------------------------------------------
    private var pendingPermission: PermissionRequest? = null

    private val cameraPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val req = pendingPermission ?: return@registerForActivityResult
        pendingPermission = null
        if (granted) req.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) else req.deny()
    }

    // --- 3. Dateiauswahl ---------------------------------------------------------------------------
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    // „*/*“: Samsung Health meldet CSV-Dateien je nach Datei-App mit unterschiedlichen Typen – IRONLOG prüft den Inhalt selbst.
    private val pickFiles = registerForActivityResult(
        ActivityResultContracts.OpenMultipleDocuments()
    ) { uris: List<Uri> ->
        fileCallback?.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
        fileCallback = null
    }

    private val pickFile = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri: Uri? ->
        fileCallback?.onReceiveValue(if (uri == null) null else arrayOf(uri))
        fileCallback = null
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // --- 5. Randlos: Die WebView sitzt in einem Rahmen, der Platz für Systemleisten, Kamera-Aussparung und
        // Tastatur lässt. Ohne das liegt die Tab-Leiste unter der 3-Tasten-Navigation und Eingabefelder unter der Tastatur.
        val root = FrameLayout(this)
        root.setBackgroundColor(Color.BLACK)             // wie die App (theme-color #000000)
        webView = WebView(this)
        webView.setBackgroundColor(Color.BLACK)
        root.addView(webView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowCompat.getInsetsController(window, root).apply {
            isAppearanceLightStatusBars = false          // helle Symbole auf dunklem Grund
            isAppearanceLightNavigationBars = false
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            WindowInsetsCompat.CONSUMED
        }

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true                 // IndexedDB/localStorage – ohne das gehen Daten verloren
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false // Kamerabild im Scanner
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        webView.addJavascriptInterface(Bridge(), "IronlogNative")

        webView.webViewClient = object : WebViewClient() {
            // In der App bleibt nur IRONLOG selbst. Alles andere (z. B. Links zu Open Food Facts) öffnet der Browser –
            // fremde Seiten bekommen so weder die Brücke noch die Kamera zu sehen.
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (!request.isForMainFrame) return false
                if (isAppUrl(request.url)) return false
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, request.url))
                } catch (ignored: ActivityNotFoundException) { }
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {

            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    val wantsCamera = request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
                    if (!wantsCamera || !isAppOrigin(request.origin)) {
                        request.deny(); return@runOnUiThread
                    }
                    val has = ContextCompat.checkSelfPermission(this@IronlogWebView, Manifest.permission.CAMERA) ==
                        PackageManager.PERMISSION_GRANTED
                    if (has) request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                    else {
                        pendingPermission?.deny()
                        pendingPermission = request
                        cameraPermission.launch(Manifest.permission.CAMERA)
                    }
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest) {
                if (pendingPermission === request) pendingPermission = null
            }

            override fun onShowFileChooser(
                view: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams
            ): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                try {
                    if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) pickFiles.launch(arrayOf("*/*"))
                    else pickFile.launch(arrayOf("*/*"))
                } catch (e: ActivityNotFoundException) {
                    fileCallback = null
                    callback.onReceiveValue(null)
                }
                return true
            }
        }

        // --- 4. Zurück: erst in der App zurück (schließt z. B. ein offenes Sheet), dann die App verlassen
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    isEnabled = true
                }
            }
        })

        // restoreState liefert null, wenn es nichts wiederherzustellen gab – dann normal laden
        if (savedInstanceState == null || webView.restoreState(savedInstanceState) == null) webView.loadUrl(APP_URL)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onDestroy() {
        fileCallback?.onReceiveValue(null)
        fileCallback = null
        pendingPermission = null
        super.onDestroy()
    }
}
