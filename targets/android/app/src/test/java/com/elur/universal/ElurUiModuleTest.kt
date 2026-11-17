package com.elur.universal

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ElurUiModuleTest {

    private class FakeHostRenderer : ElurHostRenderer {
        override var onNavDepthChanged: ((Int) -> Unit)? = null
        override var onBackInterceptChanged: ((Boolean) -> Unit)? = null
        override var onFirstApply: (() -> Unit)? = null
        override var nativeListEnabled: Boolean = true
        override var cesmEnabled: Boolean = false
        val rects = mutableMapOf<Int, FloatArray>()

        override fun measureNodeInWindow(id: Int): FloatArray? = rects[id]
        override fun registerModule(module: ElurModule) {}
        override fun onEngineFailed() {}
        override fun installYogaCountSampler() {}
        override fun setInspectEnabled(on: Boolean) {}
        override fun onConfigurationChanged() {}
        override fun onHotkey(event: android.view.KeyEvent, focus: android.view.View?): Boolean = false
        override fun destroy() {}
        override fun onSwipeBegin() {}
        override fun onSwipeMove(dx: Float) {}
        override fun swipeActive(): Boolean = false
        override fun onSwipeEnd(dx: Float, velocityX: Float, cancelled: Boolean) {}
    }

    @Test
    fun `measureInWindow devuelve coordenadas logicas o 0x0 si no existe`() {
        val fake = FakeHostRenderer()
        fake.rects[42] = floatArrayOf(12.5f, 34f, 180f, 48f)
        val mod = ElurUiModule(fake)

        var replyJson = ""
        var okFlag = false
        val reply = object : ModuleReply {
            override fun ok(dataJson: String) {
                okFlag = true
                replyJson = dataJson
            }
            override fun err(code: String, message: String) {
                okFlag = false
                replyJson = "$code:$message"
            }
        }

        mod.onCommand(1, "measureInWindow", "{\"id\":42}", reply)
        assertTrue(okFlag)
        val parsed = JSONObject(replyJson)
        assertEquals(12.5, parsed.getDouble("x"), 0.001)
        assertEquals(34.0, parsed.getDouble("y"), 0.001)
        assertEquals(180.0, parsed.getDouble("width"), 0.001)
        assertEquals(48.0, parsed.getDouble("height"), 0.001)

        mod.onCommand(2, "measureInWindow", "{\"id\":999}", reply)
        assertTrue(okFlag)
        val missing = JSONObject(replyJson)
        assertEquals(0.0, missing.getDouble("width"), 0.001)
        assertEquals(0.0, missing.getDouble("height"), 0.001)
    }

    @Test
    fun `setBackIntercept notifica y onSessionEnd limpia el estado`() {
        val fake = FakeHostRenderer()
        var intercepted = false
        fake.onBackInterceptChanged = { intercepted = it }
        val mod = ElurUiModule(fake)
        val reply = object : ModuleReply {
            override fun ok(dataJson: String) {}
            override fun err(code: String, message: String) {}
        }

        mod.onCommand(1, "setBackIntercept", "{\"active\":true}", reply)
        assertTrue(intercepted)

        mod.onSessionEnd()
        assertFalse(intercepted)
    }
}
