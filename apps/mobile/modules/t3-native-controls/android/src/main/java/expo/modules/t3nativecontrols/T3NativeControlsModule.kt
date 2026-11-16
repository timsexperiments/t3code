package expo.modules.t3nativecontrols

import android.webkit.CookieManager
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import expo.modules.kotlin.functions.Queues
import android.content.Intent
import android.text.format.DateFormat
import androidx.core.content.FileProvider
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.net.URI

class T3NativeControlsModule : Module() {
  private var filePreviewPromise: Promise? = null

  @Suppress("TooGenericExceptionCaught") // Clear the pending promise before rethrowing.
  override fun definition() = ModuleDefinition {
    Name("T3NativeControls")

    Function("is24HourFormat") {
      val context = appContext.reactContext ?: error("The app is not active.")
      DateFormat.is24HourFormat(context)
    }

    AsyncFunction("updateBrowserSession") { origin: String, clear: Boolean, promise: Promise ->
      val url = URI(origin)
      require(url.scheme == "https" && url.host != null && url.userInfo == null) { "Invalid proxy origin." }
      val manager = CookieManager.getInstance()
      if (!clear) {
        // React Native HTTP and WebSocket clients already use this same CookieManager.
        promise.resolve(null)
      } else {
        val names = (manager.getCookie(origin) ?: "").split(';').mapNotNull {
          it.substringBefore('=').trim().takeIf { name -> name.matches(Regex("[A-Za-z0-9_!#$%&'*+.^`|~-]+")) }
        }.toSet()
        val labels = url.host.split('.')
        val domains = labels.indices.map { labels.drop(it).joinToString(".") }
        val removals = names.flatMap { name ->
          listOf("$name=; Max-Age=0; Path=/; Secure; HttpOnly") + domains.map { domain ->
            "$name=; Max-Age=0; Path=/; Secure; HttpOnly; Domain=$domain"
          }
        }
        if (removals.isEmpty()) promise.resolve(null)
        else {
          var remaining = removals.size
          removals.forEach { cookie -> manager.setCookie(origin, cookie) {
            remaining -= 1
            if (remaining == 0) { manager.flush(); promise.resolve(null) }
          } }
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("installProxySessionCookie") { origin: String, name: String, token: String, promise: Promise ->
      val url = URI(origin)
      require(url.scheme == "https" && url.host != null && url.userInfo == null) { "Invalid proxy origin." }
      require(name.matches(Regex("t3_session(?:_[A-Za-z0-9_]+)?"))) { "Invalid T3 cookie name." }
      require(token.isNotEmpty() && token.length <= 16_384 && !token.any { it == ';' || it == ',' || it == '\r' || it == '\n' }) { "Invalid T3 credential." }
      CookieManager.getInstance().setCookie(origin, "$name=$token; Path=/; Secure; HttpOnly") { accepted ->
        if (accepted) promise.resolve(null)
        else promise.reject("ERR_PROXY_COOKIE", "Could not prepare the T3 session.", null)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("installProxyAccessCookie") { origin: String, token: String, expiresAt: Double, promise: Promise ->
      val url = URI(origin)
      require(url.scheme == "https" && url.host != null && url.userInfo == null) { "Invalid proxy origin." }
      require(token.length <= 16_384 && token.matches(Regex("[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+"))) { "Invalid proxy credential." }
      require(expiresAt.isFinite() && expiresAt > System.currentTimeMillis()) { "Proxy credential expired." }
      val format = SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss 'GMT'", Locale.US)
      format.timeZone = TimeZone.getTimeZone("GMT")
      val expires = format.format(Date(expiresAt.toLong()))
      CookieManager.getInstance().setCookie(origin, "CF_Authorization=$token; Path=/; Secure; HttpOnly; Expires=$expires") { accepted ->
        if (accepted) {
          CookieManager.getInstance().flush()
          promise.resolve(null)
        } else promise.reject("ERR_PROXY_COOKIE", "Could not save the proxy sign-in session.", null)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("openFile") { uri: String, mimeType: String, promise: Promise ->
      check(filePreviewPromise == null) { "A document viewer is already open." }
      val activity = appContext.currentActivity ?: error("The app is not active.")
      val file = File(URI(uri)).canonicalFile
      require(file.isFile) { "The file is no longer available." }
      val contentUri = FileProvider.getUriForFile(
        activity,
        "${activity.packageName}.FileSystemFileProvider",
        file
      )
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(contentUri, mimeType)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      filePreviewPromise = promise
      try {
        activity.startActivityForResult(intent, 7343)
      } catch (error: Exception) {
        filePreviewPromise = null
        throw error
      }
    }

    OnActivityResult { _, (requestCode) ->
      if (requestCode == 7343) {
        filePreviewPromise?.resolve(null)
        filePreviewPromise = null
      }
    }

    Function("getShowcasePairingUrl") {
      appContext.currentActivity?.intent?.getStringExtra("showcasePairingUrl")
    }

    Function("getShowcaseScene") {
      val storedScene = appContext.reactContext
        ?.filesDir
        ?.resolve("t3-showcase-scene")
        ?.takeIf { it.isFile }
        ?.readText()
        ?.trim()
        ?.takeIf { it.isNotEmpty() }
      storedScene ?: appContext.currentActivity?.intent?.getStringExtra("showcaseScene")
    }

    // The palette is fixed for the whole capture, so it only ever arrives as a
    // launch extra — unlike the scene, which the runner rewrites in place.
    Function("getShowcaseTheme") {
      appContext.currentActivity?.intent?.getStringExtra("showcaseTheme")
    }

    Function("prepareShowcaseCapture") {
      // Android app data is cleared by the host runner before launch.
    }

    Function("markShowcaseReady") { scene: String ->
      appContext.reactContext
        ?.filesDir
        ?.resolve("t3-showcase-ready")
        ?.writeText(scene)
    }
  }
}
