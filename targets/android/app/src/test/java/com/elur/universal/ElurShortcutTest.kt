package com.elur.universal

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * ADR-0179 — el host construye la forma canónica del combo desde la tecla y la compara con la que
 * el reconciler dejó en el payload del attach. Estos casos son los mismos que
 * tests/parity/shortcut.js verifica en el lado JS (src/ir/shortcut.ts): si divergen, un atajo
 * declarado nunca dispara en Android.
 */
class ElurShortcutTest {
    @Test
    fun comboCanonico() {
        assertEquals("ctrl+shift+s", comboOfKey("S", true, false, true, false))
        assertEquals("alt+space", comboOfKey(" ", false, true, false, false))
        assertEquals("meta+arrowleft", comboOfKey("ArrowLeft", false, false, false, true))
        assertEquals("ctrl+alt+shift+meta+k", comboOfKey("k", true, true, true, true))
        assertEquals("ctrl+plus", comboOfKey("+", true, false, false, false))
        assertEquals("escape", comboOfKey("Escape", false, false, false, false))
    }

    @Test
    fun edicionSoloConModificadorEscapeOF() {
        assertFalse(firesWhileEditing("a"))
        assertFalse(firesWhileEditing("shift+a"))
        assertTrue(firesWhileEditing("ctrl+s"))
        assertTrue(firesWhileEditing("alt+arrowleft"))
        assertTrue(firesWhileEditing("escape"))
        assertTrue(firesWhileEditing("f12"))
        assertFalse(firesWhileEditing("f25"))
    }

    @Test
    fun payloadKeyEsJsonValido() {
        val o = JSONObject(keyJson("\"", true, false, true, false))
        assertEquals("\"", o.getString("key"))
        assertTrue(o.getBoolean("ctrl"))
        assertTrue(o.getBoolean("shift"))
        assertFalse(o.has("alt"))
        assertFalse(o.has("meta"))
    }

    @Test
    fun teclasConNombreDom() {
        assertEquals("Enter", namedKey(android.view.KeyEvent.KEYCODE_ENTER))
        assertEquals("ArrowUp", namedKey(android.view.KeyEvent.KEYCODE_DPAD_UP))
        assertEquals("Backspace", namedKey(android.view.KeyEvent.KEYCODE_DEL))
        assertEquals("F5", namedKey(android.view.KeyEvent.KEYCODE_F5))
        assertEquals(" ", namedKey(android.view.KeyEvent.KEYCODE_SPACE))
    }
}
