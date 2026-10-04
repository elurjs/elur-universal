// §5 tooling — UIAutomator: conduce el dispositivo fuera de proceso
// (cold launch por intent, espera por window, asserts sobre la
// jerarquía del sistema). Complemento de los tests Espresso: aquí se
// ve la app como la ve el SO (también paneles/overlays).
package com.elur.universal

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ElurUiAutomatorTest {

    private lateinit var device: UiDevice

    // debug lleva applicationIdSuffix ".dev" — el paquete se resuelve
    // del targetContext, no hardcodeado.
    private val pkg
        get() = InstrumentationRegistry.getInstrumentation().targetContext.packageName

    private val timeout = 30_000L // primer frame JS, generoso en TCG

    @Before
    fun launch() {
        device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
        device.pressHome()
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        // Componente explícito — getLaunchIntentForPackage puede
        // resolver null bajo visibility rules de la instrumentación.
        val intent =
                Intent().setClassName(pkg, "com.elur.universal.MainActivity")
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        ctx.startActivity(intent)
    }

    @Test
    fun coldLaunch_muestraVentanaDeLaApp() {
        assertTrue(
                "la ventana de $pkg no apareció en ${timeout}ms",
                device.wait(Until.hasObject(By.pkg(pkg).depth(0)), timeout),
        )
    }

    @Test
    fun coldLaunch_renderizaContenidoInteractivo() {
        assertTrue(device.wait(Until.hasObject(By.pkg(pkg)), timeout))
        // La app raíz produce al menos un objeto clickable/focusable en
        // la jerarquía del sistema (botones, switch, inputs…).
        val content =
                device.wait(
                        Until.hasObject(By.pkg(pkg).clickable(true).focusable(true)),
                        timeout,
                ) || device.hasObject(By.pkg(pkg).focusable(true))
        assertTrue("sin contenido focusable tras ${timeout}ms", content)
    }
}
