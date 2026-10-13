// ADR-0179 — TCK de eventos on-device: gestos y teclado con entrada REAL
// por UiDevice (instrumentación → pipeline de input del SO, a diferencia
// de `adb shell input` que MIUI filtra en gestos largos/drag). Conduce
// tests/tck/events-entry.ts (bundle elurEvents.js en /data/local/tmp) y
// afirma cada carril sobre el árbol de accesibilidad. Resultados por
// logcat tag "TCK-EV" — el harness cli/tck-events-android.mjs los parsea.
package com.elur.universal

import android.content.Intent
import android.util.Log
import android.view.KeyEvent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import java.io.File
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ElurEventsTckTest {

    private lateinit var device: UiDevice
    private val results = mutableListOf<String>()
    private val ctx
        get() = InstrumentationRegistry.getInstrumentation().targetContext

    private val pkg
        get() = InstrumentationRegistry.getInstrumentation().targetContext.packageName

    private fun check(name: String, ok: Boolean, detail: String = "") {
        results += "$name ${if (ok) "PASS" else "FAIL"} $detail"
        Log.i("TCK-EV", "$name ${if (ok) "PASS" else "FAIL"} $detail")
    }

    private fun status(prefix: String): String {
        device.waitForIdle(2_000)
        return device.findObject(By.textStartsWith(prefix))?.text ?: ""
    }

    private fun keyBox(): UiObject2? = lane("tck:key-box")

    private fun focusedDesc(): String =
            device.findObject(By.focused(true))?.let {
                it.contentDescription ?: it.text ?: it.className
            }
                    ?: "none"

    private fun lane(desc: String): UiObject2? = device.wait(Until.findObject(By.desc(desc)), 5_000)

    @Before
    fun launch() {
        device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
        device.pressHome()
        val intent =
                Intent().setClassName(pkg, "com.elur.universal.MainActivity")
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                        .putExtra("appAsset", "elurEvents.js")
                        .putExtra("engine", "quickjs")
        ctx.startActivity(intent)
        device.wait(Until.hasObject(By.pkg(pkg).depth(0)), 30_000)
        device.wait(Until.hasObject(By.textStartsWith("lp:")), 15_000)
    }

    @Test
    fun eventosTck() {
        // ---- keyboard=password: `password="true"` del dump ----
        // UiObject2 no expone isPassword; el dump del árbol sí. Debe correr
        // al inicio, con el IME cerrado: abierto cubre las filas del pie y
        // uiautomator las excluye (visibleToUser=false).
        val pwDump = File(ctx.cacheDir, "pw-dump.xml")
        device.dumpWindowHierarchy(pwDump)
        val pwNode = Regex("<node[^>]*content-desc=\"tck:pw-input\"[^>]*>").find(pwDump.readText())
        check(
                "TCK-EV-KEYBOARD-PASSWORD",
                pwNode != null && pwNode.value.contains("password=\"true\""),
                if (pwNode != null) "password=true" else "tck:pw-input no en dump"
        )

        // ---- longPress + press no suprimido tras él ----
        val lpBox = lane("tck:lp-box")
        check("TCK-EV-LP-PRESENT", lpBox != null, "tck:lp-box")
        if (lpBox != null) {
            lpBox.longClick()
            Thread.sleep(700)
            val lp = status("lp:")
            val pr = status("press:")
            check(
                    "TCK-EV-LONGPRESS",
                    lp.matches(Regex("lp:\\d+,\\d+")) && pr == "press:0",
                    "$lp $pr"
            )
            lpBox.click()
            Thread.sleep(600)
            check("TCK-EV-PRESS-AFTER-LP", status("press:") == "press:1", status("press:"))
        }

        // ---- pan (drag real por swipe del instrumento) ----
        val panBox = lane("tck:pan-box")
        if (panBox != null) {
            val b = panBox.visibleBounds
            val cx = b.centerX()
            val cy = b.centerY()
            device.swipe(cx, cy, cx + 160, cy + 10, 90)
            Thread.sleep(800)
            // dx/dy llegan en dp (px/density) — el swipe de 160px ≈ 58dp
            // en density ~2.75. La fase final del texto puede ser "end".
            val m = Regex("pan:start>(\\w+) n=(\\d+) dx=(-?\\d+) dy=(-?\\d+)").find(status("pan:"))
            check(
                    "TCK-EV-PAN",
                    m != null &&
                            (m.groupValues[1] == "move" || m.groupValues[1] == "end") &&
                            m.groupValues[2].toInt() > 0 &&
                            m.groupValues[3].toInt() >= 40 &&
                            kotlin.math.abs(m.groupValues[4].toInt()) <= 20,
                    status("pan:")
            )
        } else check("TCK-EV-PAN", false, "tck:pan-box no encontrado")

        // ---- submit (Enter con el campo enfocado) + shortcut en edición ----
        val sub = lane("tck:submit-input")
        if (sub != null) {
            sub.click()
            device.waitForIdle(2_000)
            sub.text = "hola"
            device.pressKeyCode(KeyEvent.KEYCODE_ENTER)
            Thread.sleep(800)
            check("TCK-EV-SUBMIT", status("submit:") == "submit:hola", status("submit:"))
            // ámbito ventana: el atajo dispara aunque el EditText tenga foco
            device.pressKeyCode(KeyEvent.KEYCODE_K, KeyEvent.META_CTRL_ON)
            Thread.sleep(800)
            check("TCK-EV-SHORTCUT-EDITING", status("sc:") == "sc:ctrl+k n=1", status("sc:"))
        } else check("TCK-EV-SUBMIT", false, "tck:submit-input no encontrado")

        // ---- key con foco real + nombres DOM ----
        var keyFocused = keyBox()?.isFocused
        var tries = 0
        while (keyFocused != true && tries < 10) {
            device.pressKeyCode(KeyEvent.KEYCODE_TAB)
            Thread.sleep(500)
            keyFocused = keyBox()?.isFocused
            tries++
            Log.i("TCK-EV", "tab#$tries focused=${focusedDesc()}")
        }
        if (keyFocused == true) {
            // ArrowLeft mueve el foco (el listener no consume) — va último.
            val seen = mutableListOf<String>()
            for ((codes, want) in
                    listOf(
                            intArrayOf(KeyEvent.KEYCODE_DEL, 0) to "key:Backspace",
                            intArrayOf(KeyEvent.KEYCODE_ENTER, 0) to "key:Enter",
                            intArrayOf(KeyEvent.KEYCODE_A, KeyEvent.META_SHIFT_ON) to "key:A+shift",
                            intArrayOf(KeyEvent.KEYCODE_DPAD_LEFT, 0) to "key:ArrowLeft",
                    )) {
                if (codes[1] != 0) device.pressKeyCode(codes[0], codes[1])
                else device.pressKeyCode(codes[0])
                Thread.sleep(700)
                val got = status("key:")
                Log.i("TCK-EV", "key ${codes[0]} → '$got' focused=${focusedDesc()}")
                seen += if (got == want) want else "$want≠$got"
            }
            check("TCK-EV-KEY-DOM", seen.none { it.contains("≠") }, seen.joinToString(" "))

            // ---- shortcut ventana + exactitud del combo ----
            device.pressKeyCode(KeyEvent.KEYCODE_K, KeyEvent.META_CTRL_ON)
            Thread.sleep(800)
            check("TCK-EV-SHORTCUT", status("sc:") == "sc:ctrl+k n=2", status("sc:"))
            device.pressKeyCode(KeyEvent.KEYCODE_K)
            Thread.sleep(700)
            check("TCK-EV-SHORTCUT-EXACT", status("sc:") == "sc:ctrl+k n=2", status("sc:"))
        } else {
            check("TCK-EV-KEY-DOM", false, "tck:key-box no tomó foco por TAB")
            check("TCK-EV-SHORTCUT", false, "sin foco")
            check("TCK-EV-SHORTCUT-EXACT", false, "sin foco")
        }

        val fails = results.filter { it.contains(" FAIL ") }
        if (fails.isNotEmpty()) fail("TCK-EV fallos:\n" + fails.joinToString("\n"))
    }
}
