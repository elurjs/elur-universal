package com.elur.universal

import android.content.Context
import android.view.MotionEvent
import android.widget.OverScroller
import android.widget.ScrollView

/**
 * ScrollView que conoce el destino del fling (ADR-0033).
 *
 * `ScrollView.fling()` corre sobre un OverScroller INTERNO privado — no se puede leer su
 * `finalY`. En su lugar se replica la misma llamada sobre un OverScroller propio con los
 * mismos parámetros: el resultado es la posición de reposo exacta del fling en curso.
 * El evento `scroll` la reporta como `ty` (unidades lógicas) — la lista virtual puede
 * materializar la ventana del DESTINO de una vez, mientras el fling vuela encima.
 * Un drag lento no pasa por fling() → ty=-1 → el reconciler usa prefetch por velocidad.
 */
class ElurScrollView(context: Context) : ScrollView(context) {

    /** Destino del fling en px físicos, -1 si no hay fling en curso. */
    var flingTargetY: Int = -1
        private set

    private val probeScroller = OverScroller(context)

    override fun fling(velocityY: Int) {
        super.fling(velocityY)
        val maxY = maxOf(0, computeVerticalScrollRange() - height)
        probeScroller.fling(0, scrollY, 0, velocityY, 0, 0, 0, maxY, 0, height / 2)
        flingTargetY = probeScroller.finalY
    }

    override fun onTouchEvent(ev: MotionEvent): Boolean {
        // Un dedo nuevo invalida el destino — el usuario tomó el control.
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) flingTargetY = -1
        return super.onTouchEvent(ev)
    }
}
