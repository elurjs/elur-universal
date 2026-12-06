package com.bench.flutter_pulsefeed

import io.flutter.embedding.android.FlutterActivity

class MainActivity : FlutterActivity() {
  override fun onFlutterUiDisplayed() {
    super.onFlutterUiDisplayed()
    runCatching { reportFullyDrawn() }
  }
}
