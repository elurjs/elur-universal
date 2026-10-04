// §5 tooling — ATF (Accessibility Test Framework) sobre la app real.
// AccessibilityChecks.enable() intercepta cada check espresso y valida
// la jerarquía de Views visible contra las reglas ATF (touch target,
// contentDescription, clickable labels, contrast…). Una violación
// hace fallar el check — el test es "existe la pantalla y es a11y-clean".
package com.elur.universal

import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.accessibility.AccessibilityChecks
import androidx.test.espresso.assertion.ViewAssertions.matches
import androidx.test.espresso.matcher.ViewMatchers.isDisplayed
import androidx.test.espresso.matcher.ViewMatchers.isRoot
import androidx.test.ext.junit.rules.ActivityScenarioRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.hamcrest.Matchers.anything
import org.junit.BeforeClass
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ElurAccessibilityTest {

    companion object {
        @BeforeClass
        @JvmStatic
        fun enableAtf() {
            AccessibilityChecks.enable()
        }
    }

    @get:Rule val scenario = ActivityScenarioRule(MainActivity::class.java)

    @Test
    fun jerarquiaRaiz_pasaAtf() {
        // El render JS corre en otro hilo — da margen al primer frame
        // antes del check (Espresso no puede idlear sobre JsThread).
        Thread.sleep(4_000)
        onView(isRoot()).check(matches(anything()))
    }

    @Test
    fun rootView_tieneContenidoVisible() {
        Thread.sleep(4_000)
        onView(isRoot()).check(matches(isDisplayed()))
    }
}
