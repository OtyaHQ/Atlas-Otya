package com.otya.opoint

import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.CancellationSignal
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintManager
import android.text.TextUtils
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

// The runner is generated in CI. This activity is the only native addition.
// No Bluetooth, filesystem, camera or additional network permission is needed.
class MainActivity : FlutterActivity() {
    private val handler = Handler(Looper.getMainLooper())
    private var printView: WebView? = null
    private var waiting: MethodChannel.Result? = null
    private var timeout: Runnable? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            "com.otya.atlas/customer-receipt-print"
        ).setMethodCallHandler { call, result ->
            if (call.method != "printCustomerReceipt") {
                result.notImplemented()
            } else {
                val text = call.arguments as? String
                if (text.isNullOrBlank() || text.length > 120000) {
                    result.error("INVALID_RECEIPT", "Receipt is unavailable.", null)
                } else if (printView != null) {
                    result.error("PRINT_BUSY", "Finish the current print dialog.", null)
                } else {
                    openPrint(text, result)
                }
            }
        }
    }

    private fun release(view: WebView) {
        if (printView !== view) return
        timeout?.let { handler.removeCallbacks(it) }
        timeout = null
        printView = null
        view.stopLoading()
        view.destroy()
    }

    private fun fail(view: WebView) {
        waiting?.error("PRINT_UNAVAILABLE", "Android printing is unavailable.", null)
        waiting = null
        release(view)
    }

    private fun openPrint(text: String, result: MethodChannel.Result) {
        val manager = getSystemService(Context.PRINT_SERVICE) as? PrintManager
        if (manager == null || isFinishing || isDestroyed) {
            result.error("PRINT_UNAVAILABLE", "Android printing is unavailable.", null)
            return
        }
        val view = try {
            WebView(this)
        } catch (_: RuntimeException) {
            result.error("PRINT_UNAVAILABLE", "Android printing is unavailable.", null)
            return
        }
        printView = view
        waiting = result
        try {
            view.settings.javaScriptEnabled = false
            view.settings.allowFileAccess = false
            view.settings.allowContentAccess = false
            view.settings.blockNetworkLoads = true
            view.settings.domStorageEnabled = false
            view.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView, request: WebResourceRequest
                ): Boolean = true

                override fun onPageFinished(view: WebView, url: String) {
                    if (printView !== view || waiting == null) return
                    timeout?.let { handler.removeCallbacks(it) }
                    timeout = null
                    try {
                        val adapter = view.createPrintDocumentAdapter("Atlas customer receipt")
                        // Keep the isolated WebView alive until Android has finished
                        // producing the document, including cancellation.
                        val wrapper = object : PrintDocumentAdapter() {
                            override fun onStart() = adapter.onStart()
                            override fun onLayout(
                                oldAttributes: PrintAttributes?, newAttributes: PrintAttributes?,
                                cancellationSignal: CancellationSignal?, callback: LayoutResultCallback?,
                                extras: Bundle?
                            ) = adapter.onLayout(oldAttributes, newAttributes, cancellationSignal, callback, extras)

                            override fun onWrite(
                                pages: Array<out PageRange>?, destination: ParcelFileDescriptor?,
                                cancellationSignal: CancellationSignal?, callback: WriteResultCallback?
                            ) = adapter.onWrite(pages, destination, cancellationSignal, callback)

                            override fun onFinish() {
                                try {
                                    adapter.onFinish()
                                } finally {
                                    handler.post { release(view) }
                                }
                            }
                        }
                        manager.print(
                            "Atlas customer receipt", wrapper, PrintAttributes.Builder().build()
                        )
                        waiting?.success(null)
                        waiting = null
                    } catch (_: RuntimeException) {
                        fail(view)
                    }
                }
            }
            // Only escaped, local text. Never load a remote resource or raw HTML.
            val html = """<!doctype html><html><head><meta charset="utf-8">
                <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
                <style>body{background:white;color:black;font:13px sans-serif;margin:0 auto;padding:8px;max-width:72mm}
                pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.45}</style>
                </head><body><pre>${TextUtils.htmlEncode(text)}</pre></body></html>"""
            val deadline = Runnable { if (printView === view && waiting != null) fail(view) }
            timeout = deadline
            handler.postDelayed(deadline, 15000)
            view.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null)
        } catch (_: RuntimeException) {
            fail(view)
        }
    }

    override fun onDestroy() {
        waiting?.error("PRINT_UNAVAILABLE", "Print dialog closed.", null)
        waiting = null
        printView?.let { release(it) }
        super.onDestroy()
    }
}
