package com.elur.universal

import android.content.Context
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.OverScroller
import android.widget.ProgressBar
import android.widget.ScrollView
import kotlin.math.roundToInt

/**
 * ScrollView vertical que conoce el destino del fling (ADR-0033) y soporta
 * paging, inverted y pull-to-refresh (P1.1).
 */
class ElurScrollView(context: Context) : ScrollView(context) {

    /**
     * Superficie interna de contenido (paridad con `n.inner = gtk_fixed_new()` en Linux y el
     * `Canvas` interno de Windows): `android.widget.ScrollView` solo admite un hijo directo, pero
     * el contrato IR de `<scroll-view>` permite N hijos directos (p.ej. `List` estática A2UI).
     */
    val contentView: FrameLayout =
            FrameLayout(context).apply {
                clipChildren = false
                clipToPadding = false
            }

    var padBottomPx: Int = 0

    init {
        addView(
                contentView,
                LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT),
        )
    }

    fun syncContentExtent() {
        var maxBottom = 0
        for (i in 0 until contentView.childCount) {
            val ch = contentView.getChildAt(i)
            if (ch.visibility == View.GONE || ch.tag === NATIVE_LIST_CHILD) continue
            val lp = ch.layoutParams as? FrameLayout.LayoutParams
            val bottom = (lp?.topMargin ?: 0) + (lp?.height?.coerceAtLeast(0) ?: ch.height)
            if (bottom > maxBottom) maxBottom = bottom
        }
        val extent = maxBottom + padBottomPx
        var changed = false
        if (contentView.minimumHeight != extent) {
            contentView.minimumHeight = extent
            changed = true
        }
        val clp = contentView.layoutParams
        if (clp != null && extent > 0 && clp.height != extent) {
            clp.height = extent
            contentView.layoutParams = clp
            changed = true
        }
        if (changed) contentView.requestLayout()
    }

    var flingTargetY: Int = -1
        private set

    var onOwnScroll: (() -> Unit)? = null
    var onRefreshTrigger: (() -> Unit)? = null
    var pagingEnabled: Boolean = false
    var invertedEnabled: Boolean = false
    var isRefreshing: Boolean = false
        set(value) {
            field = value
            refreshSpinner?.visibility = if (value) View.VISIBLE else View.GONE
        }

    private var refreshSpinner: ProgressBar? = null
    private var pullStartY = -1f
    private var pullArmed = false

    val stickyViews = java.util.WeakHashMap<View, Float>()

    fun ensureRefreshSpinner() {
        if (refreshSpinner != null) return
        val parentGroup = parent as? FrameLayout ?: return
        val size = (28 * resources.displayMetrics.density).toInt()
        val pb = ProgressBar(context).apply {
            isIndeterminate = true
            visibility = if (isRefreshing) View.VISIBLE else View.GONE
        }
        val lp = FrameLayout.LayoutParams(size, size).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            topMargin = (8 * resources.displayMetrics.density).toInt()
        }
        parentGroup.addView(pb, lp)
        refreshSpinner = pb
    }

    override fun onScrollChanged(l: Int, t: Int, oldl: Int, oldt: Int) {
        super.onScrollChanged(l, t, oldl, oldt)
        if (t != oldt || l != oldl) {
            onOwnScroll?.invoke()
            applySticky()
        }
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val wasZero = scrollY == 0
        super.onLayout(changed, l, t, r, b)
        if (invertedEnabled && wasZero) {
            val maxY = maxOf(0, computeVerticalScrollRange() - height)
            if (maxY > 0) scrollTo(scrollX, maxY)
        }
        if (stickyViews.isNotEmpty()) applySticky()
    }

    internal fun applySticky() {
        if (stickyViews.isEmpty()) return
        for ((v, thrPx) in stickyViews) {
            var top = 0
            var n: View? = v
            while (n != null && n !== this) {
                top += n.top
                n = n.parent as? View
            }
            if (n !== this) continue
            val p = v.parent as? View ?: continue
            val parentH = if (p === this) computeVerticalScrollRange() else p.height
            val maxOff = (parentH - v.top - v.height).coerceAtLeast(0)
            val off = (scrollY + thrPx.toInt() - top).coerceIn(0, maxOff)
            if (v.translationY != off.toFloat()) v.translationY = off.toFloat()
            val z = if (off > 0) 1f else 0f
            if (v.translationZ != z) v.translationZ = z
        }
    }

    private val probeScroller = OverScroller(context)

    override fun fling(velocityY: Int) {
        if (pagingEnabled && height > 0) {
            val page = height
            val curPage = scrollY.toFloat() / page
            val targetPage = when {
                velocityY > 300 -> kotlin.math.ceil(curPage).toInt()
                velocityY < -300 -> kotlin.math.floor(curPage).toInt()
                else -> curPage.roundToInt()
            }
            val maxY = maxOf(0, computeVerticalScrollRange() - height)
            val targetY = (targetPage * page).coerceIn(0, maxY)
            flingTargetY = targetY
            smoothScrollTo(scrollX, targetY)
            return
        }
        super.fling(velocityY)
        val maxY = maxOf(0, computeVerticalScrollRange() - height)
        probeScroller.fling(0, scrollY, 0, velocityY, 0, 0, 0, maxY, 0, height / 2)
        flingTargetY = probeScroller.finalY
    }

    override fun onTouchEvent(ev: MotionEvent): Boolean {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                flingTargetY = -1
                if (onRefreshTrigger != null && !canScrollVertically(-1)) {
                    pullStartY = ev.y
                    pullArmed = false
                } else {
                    pullStartY = -1f
                }
            }
            MotionEvent.ACTION_MOVE -> {
                if (pullStartY >= 0f) {
                    if (canScrollVertically(-1)) {
                        pullStartY = -1f
                        pullArmed = false
                    } else {
                        val dy = ev.y - pullStartY
                        pullArmed = dy >= 56f * resources.displayMetrics.density
                    }
                }
            }
            MotionEvent.ACTION_UP -> {
                if (pullArmed) {
                    pullArmed = false
                    pullStartY = -1f
                    onRefreshTrigger?.invoke()
                }
                val handled = super.onTouchEvent(ev)
                if (pagingEnabled && flingTargetY < 0 && height > 0) {
                    val maxY = maxOf(0, computeVerticalScrollRange() - height)
                    val snapped = ((scrollY.toFloat() / height).roundToInt() * height).coerceIn(0, maxY)
                    smoothScrollTo(scrollX, snapped)
                }
                return handled
            }
            MotionEvent.ACTION_CANCEL -> {
                pullStartY = -1f
                pullArmed = false
            }
        }
        return super.onTouchEvent(ev)
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val child = if (contentView.childCount == 1) contentView.getChildAt(0) else null
        if (child?.tag === NATIVE_LIST_CHILD) {
            val exactH =
                    MeasureSpec.makeMeasureSpec(
                            MeasureSpec.getSize(heightMeasureSpec),
                            MeasureSpec.EXACTLY,
                    )
            contentView.measure(widthMeasureSpec, exactH)
            setMeasuredDimension(
                    MeasureSpec.getSize(widthMeasureSpec),
                    MeasureSpec.getSize(heightMeasureSpec),
            )
            return
        }
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }

    fun contentHeightPx(): Int = computeVerticalScrollRange()
    fun contentWidthPx(): Int = computeHorizontalScrollRange()

    companion object {
        const val NATIVE_LIST_CHILD = "elur:native-list-child"
    }
}

/**
 * Contrapartida horizontal de [ElurScrollView] cuando `horizontal=true`.
 */
class ElurHorizontalScrollView(context: Context) : HorizontalScrollView(context) {

    val contentView: FrameLayout =
            FrameLayout(context).apply {
                clipChildren = false
                clipToPadding = false
            }

    var padRightPx: Int = 0

    init {
        addView(
                contentView,
                LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.MATCH_PARENT),
        )
    }

    fun syncContentExtent() {
        var maxRight = 0
        for (i in 0 until contentView.childCount) {
            val ch = contentView.getChildAt(i)
            if (ch.visibility == View.GONE || ch.tag === ElurScrollView.NATIVE_LIST_CHILD) continue
            val lp = ch.layoutParams as? FrameLayout.LayoutParams
            val right = (lp?.leftMargin ?: 0) + (lp?.width?.coerceAtLeast(0) ?: ch.width)
            if (right > maxRight) maxRight = right
        }
        val extent = maxRight + padRightPx
        if (contentView.minimumWidth != extent) {
            contentView.minimumWidth = extent
        }
    }

    var onOwnScroll: (() -> Unit)? = null
    var pagingEnabled: Boolean = false
    var invertedEnabled: Boolean = false

    override fun onScrollChanged(l: Int, t: Int, oldl: Int, oldt: Int) {
        super.onScrollChanged(l, t, oldl, oldt)
        if (l != oldl || t != oldt) {
            onOwnScroll?.invoke()
        }
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val wasZero = scrollX == 0
        super.onLayout(changed, l, t, r, b)
        if (invertedEnabled && wasZero) {
            val maxX = maxOf(0, computeHorizontalScrollRange() - width)
            if (maxX > 0) scrollTo(maxX, scrollY)
        }
    }

    override fun fling(velocityX: Int) {
        if (pagingEnabled && width > 0) {
            val page = width
            val curPage = scrollX.toFloat() / page
            val targetPage = when {
                velocityX > 300 -> kotlin.math.ceil(curPage).toInt()
                velocityX < -300 -> kotlin.math.floor(curPage).toInt()
                else -> curPage.roundToInt()
            }
            val maxX = maxOf(0, computeHorizontalScrollRange() - width)
            smoothScrollTo((targetPage * page).coerceIn(0, maxX), scrollY)
            return
        }
        super.fling(velocityX)
    }

    override fun onTouchEvent(ev: MotionEvent): Boolean {
        val handled = super.onTouchEvent(ev)
        if (ev.actionMasked == MotionEvent.ACTION_UP && pagingEnabled && width > 0) {
            val maxX = maxOf(0, computeHorizontalScrollRange() - width)
            val snapped = ((scrollX.toFloat() / width).roundToInt() * width).coerceIn(0, maxX)
            smoothScrollTo(snapped, scrollY)
        }
        return handled
    }

    fun contentHeightPx(): Int = computeVerticalScrollRange()
    fun contentWidthPx(): Int = computeHorizontalScrollRange()
}
