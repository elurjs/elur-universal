// §5 tooling — Macrobenchmark: cold/warm startup de la app real
// (engine boot + primer frame JS). CompilationMode.None: el emulador
// no garantiza perfiles AOT; el número mide lo que un usuario vería en
// cold start sin compilación guiada. En dispositivo físico conviene
// CompilationMode.Partial(baselineProfile) para cifras de producción.
package com.elur.benchmark

import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.StartupMode
import androidx.benchmark.macro.StartupTimingMetric
import androidx.benchmark.macro.junit4.MacrobenchmarkRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import org.junit.Assume
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class StartupBenchmark {

        @get:Rule val benchmarkRule = MacrobenchmarkRule()

        private val pkg = "com.elur.universal.dev" // applicationId + debug suffix

        @Test fun coldStartup() = startup(StartupMode.COLD)

        @Test fun warmStartup() = startup(StartupMode.WARM)

        private fun startup(mode: StartupMode) {
                try {
                        benchmarkRule.measureRepeated(
                                packageName = pkg,
                                metrics = listOf(StartupTimingMetric()),
                                compilationMode = CompilationMode.None(),
                                iterations = 3,
                                startupMode = mode,
                                setupBlock = { pressHome() },
                        ) {
                                startActivityAndWait()
                                // Primer frame real: espera a que la
                                // jerarquía tenga contenido focusable —
                                // el tiempo hasta frame no basta, el
                                // boot del engine termina en JsThread.
                                device.wait(
                                        Until.hasObject(By.pkg(pkg).focusable(true)),
                                        30_000,
                                )
                        }
                } catch (e: IllegalArgumentException) {
                        // La métrica exige slices que el entorno puede no
                        // emitir: emulador TCG sin UI/RT en perfetto, MIUI
                        // sin el slice `launching` de system_server. Es
                        // limitación del entorno, no de la app: skip
                        // honesto en vez de fallo. Los traces capturados
                        // siguen siendo válidos — `android_startups` de
                        // trace_processor extrae TTID/TTFD de ellos.
                        Assume.assumeNoException(
                                "perfetto sin slices requeridos por la métrica en este entorno",
                                e,
                        )
                }
        }

        // Fallback sin perfetto: en este emulador (TCG) el trace no emite
        // slices UI/RT de la app y StartupTimingMetric queda vacío — la
        // actividad sí dibuja (logcat "Displayed +Nms"). `am start -W`
        // reporta TotalTime/WaitTime por arranque: métrica wall-clock de
        // cold launch real que funciona en cualquier entorno.
        @Test
        fun coldStartupAmStartWallClock() {
                val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
                val times = mutableListOf<Long>()
                repeat(3) {
                        device.executeShellCommand("am force-stop $pkg")
                        val out =
                                device.executeShellCommand(
                                        "am start -W -n $pkg/com.elur.universal.MainActivity"
                                )
                        val total = Regex("TotalTime:\\s*(\\d+)").find(out)?.groupValues?.get(1)
                        checkNotNull(total) { "am start -W no reportó TotalTime:\n$out" }
                        times.add(total.toLong())
                        device.wait(Until.hasObject(By.pkg(pkg).focusable(true)), 30_000)
                        device.pressHome()
                }
                // Reporte por status para el run log — la serie completa viaja
                // en additionalTestOutput del runner.
                InstrumentationRegistry.getInstrumentation()
                        .sendStatus(
                                2,
                                android.os.Bundle().apply {
                                        putString(
                                                "coldStartupAmStart_ms",
                                                times.joinToString(","),
                                        )
                                },
                        )
        }
}
