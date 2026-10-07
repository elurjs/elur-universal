// §2 update-semantics ABI 9 end-to-end (ADR-0108): la pantalla
// examples/a11ysem declara cada clave del vocabulario y este test
// verifica la materialización real en Views/AccessibilityNodeInfo
// on-device — contentDescription, roleDescription,
// accessibilityLiveRegion, isSelected, isEnabled, hintText e
// importantForAccessibility.
package com.elur.universal

import android.content.Intent
import android.view.View
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.matcher.ViewMatchers.withContentDescription
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.hamcrest.Description
import org.hamcrest.Matcher
import org.hamcrest.TypeSafeMatcher
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ElurSemanticsTest {

    private fun scenario(): ActivityScenario<MainActivity> {
        val intent =
                Intent(ApplicationProvider.getApplicationContext(), MainActivity::class.java)
                        .putExtra("appAsset", "elurA11y.js")
        return ActivityScenario.launch(intent)
    }

    private fun nodeMatcher(desc: String, check: (View) -> Boolean): Matcher<View> =
            object : TypeSafeMatcher<View>() {
                override fun describeTo(d: Description) {
                    d.appendText(desc)
                }

                override fun matchesSafely(v: View) = check(v)
            }

    @Test
    fun updateSemantics_materializaEnNodeInfo() {
        scenario().use {
            Thread.sleep(4_000)
            // label → contentDescription
            onView(withContentDescription("Botón semántico")).check { v, _ -> assert(v != null) }
            // role → AccessibilityNodeInfo.roleDescription
            onView(
                            nodeMatcher("role=button") { v ->
                                v.contentDescription == "Botón semántico" &&
                                        v.createAccessibilityNodeInfo()
                                                ?.extras
                                                ?.getCharSequence(
                                                        "AccessibilityNodeInfo.roleDescription"
                                                )
                                                ?.toString() == "button"
                            }
                    )
                    .check { v, _ -> assert(v != null) }
            // live="polite" → accessibilityLiveRegion=1
            onView(
                            nodeMatcher("liveRegion polite") {
                                it.accessibilityLiveRegion == View.ACCESSIBILITY_LIVE_REGION_POLITE
                            }
                    )
                    .check { v, _ -> assert(v != null) }
            // checked → CompoundButton marcado
            onView(withContentDescription("Interruptor activo")).check { v, _ ->
                assert(v is android.widget.CompoundButton && v.isChecked) {
                    "switch no materializó checked"
                }
            }
            // selected → View.isSelected
            onView(withContentDescription("Ítem seleccionado")).check { v, _ ->
                assert(v.isSelected) { "selected no materializó" }
            }
            // disabled → !isEnabled
            onView(withContentDescription("Botón deshabilitado")).check { v, _ ->
                assert(!v.isEnabled) { "disabled no materializó" }
            }
            // hint → nodeInfo.hintText
            onView(
                            nodeMatcher("hintText") { v ->
                                v.createAccessibilityNodeInfo()?.let {
                                    it.hintText == "Texto de ayuda"
                                } == true
                            }
                    )
                    .check { v, _ -> assert(v != null) }
            // accessible=false → IMPORTANT_FOR_ACCESSIBILITY_NO
            onView(
                            nodeMatcher("accessible=false") {
                                it.importantForAccessibility == View.IMPORTANT_FOR_ACCESSIBILITY_NO
                            }
                    )
                    .check { v, _ -> assert(v != null) }
            // focused → hasFocus (ADR-0149: requestFocus + evento de
            // foco de accesibilidad — la vista termina con foco real)
            onView(withContentDescription("Campo enfocado")).check { v, _ ->
                assert(v.hasFocus()) { "focused no materializó" }
            }
        }
    }
}
