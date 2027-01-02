package com.example.tvscreensaver

import android.annotation.SuppressLint
import android.graphics.Color
import android.service.dreams.DreamService
import android.util.Base64
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient

class ScreensaverDreamService : DreamService() {

    private var webView: WebView? = null
    private var loadedOnce = false
    private var hasLoadedSuccessfully = false
    private var mainFrameFailed = false
    private var fallbackShown = false

    override fun onCreate() {
        super.onCreate()
        isInteractive = true
        isFullscreen = true
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onDreamingStarted() {
        super.onDreamingStarted()
        isInteractive = true
        isFullscreen = true

        if (webView == null) {
            val wv = WebView(this).apply {
                setBackgroundColor(Color.BLACK)
                overScrollMode = View.OVER_SCROLL_NEVER
                isVerticalScrollBarEnabled = false
                isHorizontalScrollBarEnabled = false
                settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    cacheMode = WebSettings.LOAD_DEFAULT
                    mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    allowFileAccess = false
                    allowContentAccess = false
                    setSupportZoom(false)
                    builtInZoomControls = false
                    displayZoomControls = false
                    mediaPlaybackRequiresUserGesture = false
                }
                webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView?, url: String?) {
                        super.onPageFinished(view, url)
                        if (!fallbackShown && !mainFrameFailed) {
                            hasLoadedSuccessfully = true
                        }
                    }

                    override fun onReceivedError(
                        view: WebView?,
                        request: WebResourceRequest?,
                        error: WebResourceError?
                    ) {
                        super.onReceivedError(view, request, error)
                        if (request?.isForMainFrame == true) {
                            mainFrameFailed = true
                            if (!hasLoadedSuccessfully && !fallbackShown) {
                                fallbackShown = true
                                loadFallbackScreen(view)
                            }
                        }
                    }
                }
            }
            setContentView(wv)
            webView = wv
            wv.isFocusable = true
            wv.isFocusableInTouchMode = true
            wv.requestFocus()
        }

        val wv = webView ?: return
        wv.requestFocus()
        wv.onResume()
        wv.resumeTimers()

        if (!loadedOnce) {
            loadedOnce = true
            mainFrameFailed = false
            wv.loadUrl(SCREENSAVER_URL)
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val keyName = when (event.keyCode) {
            KeyEvent.KEYCODE_DPAD_LEFT -> "left"
            KeyEvent.KEYCODE_DPAD_RIGHT -> "right"
            KeyEvent.KEYCODE_DPAD_UP -> "up"
            KeyEvent.KEYCODE_DPAD_DOWN -> "down"
            KeyEvent.KEYCODE_DPAD_CENTER -> "select"
            KeyEvent.KEYCODE_ENTER -> "select"
            KeyEvent.KEYCODE_NUMPAD_ENTER -> "select"
            else -> null
        }
        if (keyName != null) {
            if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
                webView?.evaluateJavascript("window.tvScreensaverKey && window.tvScreensaverKey('$keyName')", null)
            }
            return true
        }
        if ((event.keyCode == KeyEvent.KEYCODE_BACK || event.keyCode == KeyEvent.KEYCODE_ESCAPE) && event.action == KeyEvent.ACTION_DOWN) {
            finish()
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    override fun onDreamingStopped() {
        webView?.onPause()
        webView?.pauseTimers()
        super.onDreamingStopped()
    }

    override fun onDetachedFromWindow() {
        webView?.let { wv ->
            wv.stopLoading()
            wv.loadUrl("about:blank")
            wv.clearHistory()
            wv.removeAllViews()
            (wv.parent as? ViewGroup)?.removeView(wv)
            wv.destroy()
        }
        webView = null
        loadedOnce = false
        hasLoadedSuccessfully = false
        mainFrameFailed = false
        fallbackShown = false
        super.onDetachedFromWindow()
    }

    private fun loadFallbackScreen(view: WebView?) {
        val target = view ?: webView ?: return
        val html = FALLBACK_HTML.toByteArray(Charsets.UTF_8)
        val encoded = Base64.encodeToString(html, Base64.NO_WRAP)
        target.loadUrl("data:text/html;base64,$encoded")
    }

    companion object {
        const val SCREENSAVER_URL = "https://filler03.duckdns.org/screensavers/christmas/"

        private const val FALLBACK_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#070a0f;color:#e5e7eb;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;cursor:none;display:flex;align-items:center;justify-content:center;text-align:center}
h1{font-size:5vmin;font-weight:600;margin:0 0 1.5vmin}
p{font-size:2.6vmin;color:#a7b0be;margin:0}
</style>
</head>
<body>
<div>
<h1>TaskChicken Screensaver</h1>
<p>Waiting for connection...</p>
</div>
</body>
</html>"""
    }
}
