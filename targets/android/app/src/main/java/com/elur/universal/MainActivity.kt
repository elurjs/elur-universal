package com.elur.universal

import android.app.Activity
import android.os.Bundle
import android.widget.FrameLayout

/**
 * Tracer bullet M0.6 — QuickJS-ng estático + Platform Views.
 * Evals: elurSignals.js + elurApp.js (reconciler + ui + host + counter).
 */
class MainActivity : Activity() {
    private lateinit var renderer: ElurRenderer

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val container = FrameLayout(this)
        setContentView(container)

        renderer = ElurRenderer(container, ElurBridge)

        val signalsSource = assets.open("elurSignals.js").bufferedReader().use { it.readText() }
        val appSource = assets.open("elurApp.js").bufferedReader().use { it.readText() }

        ElurBridge.init(renderer, signalsSource, appSource)
    }

    override fun onDestroy() {
        super.onDestroy()
        ElurBridge.destroy()
    }
}
