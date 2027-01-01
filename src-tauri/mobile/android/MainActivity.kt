package com.dunnecorp.dunnelens

// DunneLens's own activity. Kept in src-tauri/mobile/android/ and copied over the one
// `tauri android init` generates (gen/android is not committed) by tools/mobile/patch-android.mjs.

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import java.io.File

class MainActivity : TauriActivity() {
  private var webView: WebView? = null
  private var tts: TextToSpeech? = null
  /** pending, ready or none (no speech engine, or it failed to start). */
  @Volatile private var ttsStatus = "pending"

  override fun onCreate(savedInstanceState: Bundle?) {
    // The toolbar band under the status bar is navy in every look, so the status-bar icons
    // are light. The navigation bar keeps following the system's light or dark mode.
    enableEdgeToEdge(statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT))
    super.onCreate(savedInstanceState)
    // A recreated activity (rotation) carries the intent it was opened with: import it once.
    if (savedInstanceState == null) receive(intent)
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    webView.addJavascriptInterface(SpeechBridge(), "DunneLensSpeech")
  }

  override fun onDestroy() {
    tts?.shutdown()
    tts = null
    webView = null
    super.onDestroy()
  }

  /**
   * Read aloud with the device's own voice. The Android System WebView has no speechSynthesis,
   * so the page (frontend/src/lib/systemVoice.ts) speaks through this instead: one utterance at
   * a time, each with the page's id, and each ending in a call to window.__dunnelensSpeech(id,
   * event) with event "end", "stopped" or "error". The engine starts on the first use.
   */
  private inner class SpeechBridge {
    @JavascriptInterface
    fun status(): String = ttsStatus

    @JavascriptInterface
    fun speak(id: String, text: String, rate: Float): Boolean {
      val engine = engine() ?: return false
      engine.setSpeechRate(rate.coerceIn(0.25f, 4f))
      if (ttsStatus == "ready") return engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) == TextToSpeech.SUCCESS
      // Still starting: speak once it is ready.
      pendingUtterance = Triple(id, text, rate)
      return true
    }

    @JavascriptInterface
    fun stop() {
      pendingUtterance = null
      tts?.stop()
    }
  }

  @Volatile private var pendingUtterance: Triple<String, String, Float>? = null

  @Synchronized
  private fun engine(): TextToSpeech? {
    if (ttsStatus == "none") return null
    tts?.let { return it }
    val engine = TextToSpeech(applicationContext) { result ->
      ttsStatus = if (result == TextToSpeech.SUCCESS) "ready" else "none"
      val waiting = pendingUtterance
      pendingUtterance = null
      if (waiting == null) return@TextToSpeech
      val (id, text, rate) = waiting
      // engine() holds the lock until `tts` is set, so this never sees it unset.
      val started = synchronized(this@MainActivity) { tts }
      val spoken = ttsStatus == "ready" && started?.let {
        it.setSpeechRate(rate.coerceIn(0.25f, 4f))
        it.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) == TextToSpeech.SUCCESS
      } == true
      if (!spoken) notifyPage(id, "error")
    }
    engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
      override fun onStart(utteranceId: String) {}
      override fun onDone(utteranceId: String) = notifyPage(utteranceId, "end")
      override fun onStop(utteranceId: String, interrupted: Boolean) = notifyPage(utteranceId, "stopped")
      @Deprecated("Deprecated in Java")
      override fun onError(utteranceId: String) = notifyPage(utteranceId, "error")
      override fun onError(utteranceId: String, errorCode: Int) = notifyPage(utteranceId, "error")
    })
    tts = engine
    return engine
  }

  private fun notifyPage(id: String, event: String) {
    // Ids come from the page and are "u" plus digits; anything else is never echoed into script.
    if (!Regex("u[0-9]{1,12}").matches(id)) return
    runOnUiThread {
      webView?.evaluateJavascript("window.__dunnelensSpeech && window.__dunnelensSpeech('$id','$event')", null)
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    receive(intent)
  }

  /**
   * "Open with DunneLens" from Files or a Share sheet: copies the shared stream into the inbox
   * the Rust side imports from (src-tauri/src/mobile/mod.rs, `sweep_inbox`). The page asks for
   * the result when it comes back into view (frontend/src/lib/bundles.ts), which happens after
   * this returns. The bundle itself is checked by the importer, which rejects anything else.
   */
  private fun receive(intent: Intent?) {
    val uri: Uri = when (intent?.action) {
      Intent.ACTION_VIEW -> intent.data
      Intent.ACTION_SEND ->
        if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        else @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_STREAM)
      else -> null
    } ?: return
    // Tauri's app_data_dir() on Android is the app's dataDir itself (measured on the emulator:
    // bundles/ and progress/ sit directly in it), so the inbox is <dataDir>/inbox.
    val inbox = File(dataDir, "inbox")
    try {
      inbox.mkdirs()
      val base = (displayName(uri) ?: "Book").substringBeforeLast('.').replace(Regex("[^A-Za-z0-9 _.-]"), "_").take(80).ifBlank { "Book" }
      val part = File(inbox, "$base-${System.currentTimeMillis()}.part")
      var copied = 0L
      contentResolver.openInputStream(uri)?.use { input ->
        part.outputStream().use { output ->
          val buffer = ByteArray(64 * 1024)
          while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            copied += n
            if (copied > MAX_BYTES) throw IllegalStateException("larger than a bundle can be")
            output.write(buffer, 0, n)
          }
        }
      } ?: throw IllegalStateException("could not be read")
      // Only a finished copy gets the extension the importer looks for.
      if (!part.renameTo(File(inbox, part.name.removeSuffix(".part") + ".dunnelens"))) part.delete()
    } catch (e: Exception) {
      Log.w("DunneLens", "Open with DunneLens: ${e.message}")
      inbox.listFiles { f -> f.name.endsWith(".part") }?.forEach { it.delete() }
    }
  }

  private fun displayName(uri: Uri): String? =
    contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
      if (c.moveToFirst()) c.getString(0) else null
    } ?: uri.lastPathSegment

  companion object {
    // bundle_store::MAX_TOTAL_BYTES
    private const val MAX_BYTES = 512L * 1024 * 1024
  }
}
