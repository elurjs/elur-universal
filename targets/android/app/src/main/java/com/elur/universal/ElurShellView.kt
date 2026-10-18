package com.elur.universal

// Swipe-back interactivo (ADR-0013): recognizer de edge-drag sobre el
// shell. DOWN en la zona de borde (24dp) + drag horizontal dominante →
// intercepta y conduce translationX de top/prev via ElurRenderer — sin
// round-trip JS por move; JS solo monta el preview (popPreview) y
// commitea/cancela al soltar. Espejo del recognizer web
// (backends/web/index.ts attachSwipeBack): mismos umbrales (≥33% o
// flick ≥0.3px/ms) y mismo parallax (top 0→w, prev −30%→0).
// Nota: en API 29+ con navegación por gestos el borde lo posee el
// sistema (predictive back → __elur_back). El recognizer cubre API<29
// y nav por botones; reclamar el borde vía setSystemGestureExclusionRects
// quedó descartado: la cuota del sistema es 200dp verticales por app →
// exclusión parcial (solo franja inferior) = UX inconsistente.

import android.content.Context
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.ViewConfiguration
import android.widget.FrameLayout
import kotlin.math.abs

class ElurShellView(context: Context) : FrameLayout(context) {

    /**
     * El renderer conduce las views; MainActivity lo inyecta — duck-typed sobre ElurSwipeDriver
     * (views o skia-tree).
     */
    var swipeDriver: ElurSwipeDriver? = null

    private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
    private val edgeSize = 24 * resources.displayMetrics.density
    private var startX = 0f
    private var startY = 0f
    private var edgeCandidate = false
    private var dragging = false
    private var tracker: VelocityTracker? = null

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                startX = ev.x
                startY = ev.y
                edgeCandidate = ev.x <= edgeSize
                dragging = false
                if (edgeCandidate) {
                    tracker?.recycle()
                    tracker = VelocityTracker.obtain()
                    tracker?.addMovement(ev)
                }
            }
            MotionEvent.ACTION_MOVE -> {
                if (edgeCandidate && !dragging) {
                    tracker?.addMovement(ev)
                    val dx = ev.x - startX
                    val dy = ev.y - startY
                    if (dx > touchSlop && dx > abs(dy)) {
                        dragging = true
                        swipeDriver?.onSwipeBegin()
                        return true
                    }
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                edgeCandidate = false
                dragging = false
                tracker?.recycle()
                tracker = null
            }
        }
        return super.onInterceptTouchEvent(ev)
    }

    override fun onTouchEvent(ev: MotionEvent): Boolean {
        // Si ningún hijo consumió el DOWN (zona vacía/no touchable), el
        // stream MOVE/UP viene directo aquí sin pasar por onInterceptTouchEvent
        // (mFirstTouchTarget == null). Hay que devolver true en el DOWN para
        // que el stream continúe y detectar el slop en este path también.
        if (edgeCandidate && ev.actionMasked == MotionEvent.ACTION_DOWN) return true
        if (edgeCandidate && !dragging && ev.actionMasked == MotionEvent.ACTION_MOVE) {
            tracker?.addMovement(ev)
            val dx = ev.x - startX
            val dy = ev.y - startY
            if (dx > touchSlop && dx > abs(dy)) {
                dragging = true
                swipeDriver?.onSwipeBegin()
                return true
            }
        }
        if (!dragging) return super.onTouchEvent(ev)
        when (ev.actionMasked) {
            MotionEvent.ACTION_MOVE -> {
                tracker?.addMovement(ev)
                swipeDriver?.onSwipeMove(ev.x - startX)
            }
            MotionEvent.ACTION_UP -> {
                tracker?.addMovement(ev)
                tracker?.computeCurrentVelocity(1000) // px/s
                val vx = tracker?.xVelocity ?: 0f
                swipeDriver?.onSwipeEnd(ev.x - startX, vx, false)
                reset()
            }
            MotionEvent.ACTION_CANCEL -> {
                swipeDriver?.onSwipeEnd(ev.x - startX, 0f, true)
                reset()
            }
        }
        return true
    }

    private fun reset() {
        dragging = false
        edgeCandidate = false
        tracker?.recycle()
        tracker = null
    }
}
