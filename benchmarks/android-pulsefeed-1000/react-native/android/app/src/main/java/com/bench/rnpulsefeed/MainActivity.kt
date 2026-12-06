package com.bench.rnpulsefeed

import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.widget.TextView
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  override fun getMainComponentName(): String = "RnPulseFeed"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val decor = window.decorView
    var reported = false
    val listener = object : ViewTreeObserver.OnGlobalLayoutListener {
      override fun onGlobalLayout() {
        if (reported) return
        if (hasRenderedCard(decor)) {
          reported = true
          decor.viewTreeObserver.removeOnGlobalLayoutListener(this)
          decor.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
            override fun onPreDraw(): Boolean {
              decor.viewTreeObserver.removeOnPreDrawListener(this)
              runCatching { reportFullyDrawn() }
              return true
            }
          })
        }
      }
    }
    decor.viewTreeObserver.addOnGlobalLayoutListener(listener)
  }

  private fun hasRenderedCard(v: View): Boolean {
    if (v is TextView && v.width > 0 && v.height > 0 && v.text?.contains("Pedido #0001") == true) {
      return true
    }
    if (v is ViewGroup) {
      for (i in 0 until v.childCount) {
        if (hasRenderedCard(v.getChildAt(i))) return true
      }
    }
    return false
  }
}
