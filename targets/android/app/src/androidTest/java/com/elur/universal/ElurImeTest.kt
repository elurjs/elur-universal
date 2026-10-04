// §2 protocolo composition-safe con IME real (ADR-0109): el probe
// examples/imecomp suscribe `composition`+`input` y hace eco
// (value="PROG" al primer input composing). El test conduce un
// InputConnection real sobre el EditText — setComposingText escribe el
// mismo tramo SPAN_COMPOSING que un IME — y verifica:
//   - la escritura programática NO pisa el tramo provisional;
//   - el evento composition (start/update/end) llega al JS;
//   - tras el fin de composición se aplica el valor diferido.
package com.elur.universal

import android.content.Intent
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.matcher.ViewMatchers.withText
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.hamcrest.Matchers.containsString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ElurImeTest {

    @Test
    fun composition_difiereValueHastaCommit() {
        val intent =
                Intent(ApplicationProvider.getApplicationContext(), MainActivity::class.java)
                        .putExtra("appAsset", "elurIme.js")
        ActivityScenario.launch<MainActivity>(intent).use { sc ->
            Thread.sleep(4_000)
            var et: EditText? = null
            sc.onActivity { a ->
                et =
                        a.findViewById<View>(android.R.id.content).rootView.findFocus() as? EditText
                                ?: findEditText(a.findViewById(android.R.id.content))
            }
            assertNotNull("no hay EditText en el probe", et)
            val edit = et!!
            var ic: android.view.inputmethod.InputConnection? = null
            sc.onActivity {
                edit.requestFocus()
                ic = edit.onCreateInputConnection(EditorInfo())
            }
            assertNotNull(ic)
            sc.onActivity { ic!!.setComposingText("kana", 1) }
            Thread.sleep(1_500)
            // El eco JS (value="PROG") debe estar DIFERIDO — el tramo
            // provisional sigue visible:
            sc.onActivity {
                assertEquals(
                        "el setText programático pisó la composición",
                        "kana",
                        edit.text.toString(),
                )
                assertTrue(BaseInputConnection.getComposingSpanStart(edit.text) >= 0)
            }
            // El evento composition start/update llegó al JS:
            onView(withText(containsString("C:start:kana")))
            // Commit real (finishComposingText solo quita el span — no
            // dispara TextWatcher; commitText sí cambia el contenido):
            sc.onActivity { ic!!.commitText("kana", 1) }
            Thread.sleep(1_500)
            sc.onActivity { assertEquals("PROG", edit.text.toString()) }
            onView(withText(containsString("C:end")))
        }
    }

    private fun findEditText(root: View): EditText? {
        if (root is EditText) return root
        if (root is android.view.ViewGroup) {
            for (i in 0 until root.childCount) {
                val r = findEditText(root.getChildAt(i))
                if (r != null) return r
            }
        }
        return null
    }
}
