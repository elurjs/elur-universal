// ElurSwipeDriver.kt — costura del swipe-back edge entre ElurShellView
// y el renderer activo. Lo implementan ElurRenderer (Platform Views,
// default) y ElurSkiaTreeRenderer (surface "custom" opt-in) — la shell
// no conoce qué carril pinta debajo.
package com.elur.universal

interface ElurSwipeDriver {
    fun onSwipeBegin()
    fun onSwipeMove(dx: Float)
    fun swipeActive(): Boolean
    /** `cancelled=true` = cancelación gestual (volver al estado previo). */
    fun onSwipeEnd(dx: Float, velocityX: Float, cancelled: Boolean)
}

/**
 * Superficie pública que MainActivity consume del renderer activo — la implementan ElurRenderer
 * (Platform Views, default) y ElurSkiaTreeRenderer (surface "custom" opt-in). La selección es de
 * arranque (extra `surface` / manifiesto) — nunca en caliente.
 */
interface ElurHostRenderer : ElurSwipeDriver {
    var onNavDepthChanged: ((Int) -> Unit)?
    var onBackInterceptChanged: ((Boolean) -> Unit)?
    var onFirstApply: (() -> Unit)?
    var nativeListEnabled: Boolean
    var cesmEnabled: Boolean
    fun registerModule(module: ElurModule)
    fun measureNodeInWindow(id: Int): FloatArray? = null
    fun onEngineFailed()
    fun installYogaCountSampler()
    fun setInspectEnabled(on: Boolean)
    fun onConfigurationChanged()
    fun onHotkey(event: android.view.KeyEvent, focus: android.view.View?): Boolean
    fun destroy()
}
