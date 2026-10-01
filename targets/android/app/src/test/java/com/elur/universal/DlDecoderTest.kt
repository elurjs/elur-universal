package com.elur.universal

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * U15 (ADR-0069) — el decoder binario corre contra el corpus común tests/wire/corpus.json
 * (classpath): cada caso decodifica a `expected` exactamente. Fuzz: cualquier frame malformado
 * lanza IllegalArgumentException — nunca un apply parcial reconocido como éxito.
 */
class DlDecoderTest {

    private fun corpus(): JSONObject {
        val res =
                javaClass.classLoader!!.getResourceAsStream("corpus.json")
                        ?: error("corpus.json no está en test resources")
        return JSONObject(res.bufferedReader().readText())
    }

    private fun hex(s: String): ByteArray {
        val out = ByteArray(s.length / 2)
        for (i in out.indices) {
            out[i] =
                    ((Character.digit(s[i * 2], 16) shl 4) or Character.digit(s[i * 2 + 1], 16))
                            .toByte()
        }
        return out
    }

    /** Forma canónica del corpus `expected` — espejo de canonical() en gen-wire-corpus.mjs. */
    private fun toJson(op: WireOp): JSONObject {
        val o = JSONObject()
        when (op) {
            is WireOp.CreateNode -> o.put("op", "create-node").put("id", op.id).put("type", op.type)
            is WireOp.UpdateText ->
                    o.put("op", "update-text").put("id", op.id).put("value", op.value)
            is WireOp.UpdateStyle ->
                    o.put("op", "update-style").put("id", op.id).put("style", JSONObject(op.style))
            is WireOp.UpdateProps ->
                    o.put("op", "update-props").put("id", op.id).put("changedProps", op.props)
            is WireOp.InsertChild ->
                    o.put("op", "insert-child")
                            .put("parentId", op.parentId)
                            .put("childId", op.childId)
                            .put("index", op.index)
            is WireOp.RemoveChild ->
                    o.put("op", "remove-child")
                            .put("parentId", op.parentId)
                            .put("childId", op.childId)
            is WireOp.MoveChild ->
                    o.put("op", "move-child")
                            .put("parentId", op.parentId)
                            .put("childId", op.childId)
                            .put("index", op.index)
            is WireOp.DeleteNode -> o.put("op", "delete-node").put("id", op.id)
            is WireOp.AttachEvent ->
                    o.put("op", "attach-event")
                            .put("id", op.id)
                            .put("event", op.event)
                            .put("handler", op.handler)
                            .put("continuous", op.continuous)
                            .put("payload", op.payload ?: JSONObject.NULL)
            is WireOp.DetachEvent ->
                    o.put("op", "detach-event").put("id", op.id).put("event", op.event)
            is WireOp.NavPush ->
                    o.put("op", "nav-push")
                            .put("shellId", op.shellId)
                            .put("entryId", op.entryId)
                            .put("transition", op.transition)
                            .put("depth", op.depth)
                            .put("v", op.navV)
                            .put("stack", JSONArray(op.stack))
            is WireOp.NavPop ->
                    o.put("op", "nav-pop")
                            .put("shellId", op.shellId)
                            .put("entryId", op.entryId)
                            .put("transition", op.transition)
                            .put("depth", op.depth)
                            .put("v", op.navV)
                            .put("stack", JSONArray(op.stack))
            is WireOp.NavReplace ->
                    o.put("op", "nav-replace")
                            .put("shellId", op.shellId)
                            .put("fromId", op.fromId)
                            .put("toId", op.toId)
                            .put("transition", op.transition)
                            .put("depth", op.depth)
                            .put("v", op.navV)
                            .put("stack", JSONArray(op.stack))
            is WireOp.CreatePlatformView ->
                    o.put("op", "create-platform-view")
                            .put("id", op.id)
                            .put("module", op.module)
                            .put("view", op.view)
                            .put("props", op.props ?: JSONObject.NULL)
            is WireOp.UpdatePlatformViewProps ->
                    o.put("op", "update-platform-view-props")
                            .put("id", op.id)
                            .put("changedProps", op.props)
            is WireOp.SetPlatformViewVisible ->
                    o.put("op", "set-platform-view-visible")
                            .put("id", op.id)
                            .put("visible", op.visible)
            is WireOp.Layout ->
                    o.put("op", "layout")
                            .put("id", op.id)
                            .put("x", op.x.toDouble())
                            .put("y", op.y.toDouble())
                            .put("w", op.w.toDouble())
                            .put("h", op.h.toDouble())
            is WireOp.SetListTemplate ->
                    o.put("op", "set-list-template")
                            .put("id", op.id)
                            .put("rowHeight", op.rowHeight)
                            .put("template", op.template)
            is WireOp.SetListItems ->
                    o.put("op", "set-list-items").put("id", op.id).put("items", op.items)
            is WireOp.ListSplice ->
                    o.put("op", "list-splice")
                            .put("id", op.id)
                            .put("index", op.index)
                            .put("removeCount", op.removeCount)
                            .put("items", op.items)
            is WireOp.ListUpdate ->
                    o.put("op", "list-update")
                            .put("id", op.id)
                            .put("key", op.key)
                            .put("fields", op.fields)
                            .put("removed", op.removed)
            is WireOp.ListMove ->
                    o.put("op", "list-move").put("id", op.id).put("from", op.from).put("to", op.to)
            is WireOp.ResetNode -> o.put("op", "reset-node").put("id", op.id)
            // ADR-0108: Map<String,Any> con Boolean nativo — el canonical
            // del corpus serializa igual (true|false → bool JSON).
            is WireOp.UpdateSemantics ->
                    o.put("op", "update-semantics")
                            .put("id", op.id)
                            .put("semantics", JSONObject(op.semantics))
        }
        return o
    }

    @Test
    fun corpusDecodesToExpected() {
        val c = corpus()
        assertEquals(DL_ABI_VERSION, c.getInt("abi"))
        val cases = c.getJSONArray("cases")
        for (i in 0 until cases.length()) {
            val kase = cases.getJSONObject(i)
            val name = kase.getString("name")
            val frame = DlDecoder.decode(hex(kase.getString("hex")))
            assertEquals("$name: frame", kase.getInt("frame"), frame.frame)
            val expected = kase.getJSONArray("expected")
            assertEquals("$name: opCount", expected.length(), frame.ops.size)
            for (j in 0 until expected.length()) {
                val want = expected.getJSONObject(j)
                val got = toJson(frame.ops[j])
                assertTrue("$name op[$j]: want=$want got=$got", want.similar(got))
            }
        }
    }

    private fun firstCaseBytes(): ByteArray =
            hex(corpus().getJSONArray("cases").getJSONObject(0).getString("hex"))

    private fun assertThrowsIllegal(block: () -> Unit) {
        try {
            block()
            fail("debió lanzar IllegalArgumentException")
        } catch (e: IllegalArgumentException) {
            // esperado
        }
    }

    @Test
    fun fuzzTruncationsAllFail() {
        val bytes = firstCaseBytes()
        // Toda truncación de un frame válido debe fallar — ninguna puede
        // decodificar un prefijo como frame válido (opCount sin cumplir).
        for (len in 0 until bytes.size) {
            assertThrowsIllegal { DlDecoder.decode(bytes.copyOf(len)) }
        }
    }

    @Test
    fun fuzzHeaderCorruption() {
        val bytes = firstCaseBytes()
        assertThrowsIllegal { DlDecoder.decode(bytes.copyOf().also { it[0] = 0x00 }) }
        assertThrowsIllegal { DlDecoder.decode(bytes.copyOf().also { it[1] = 0x00 }) }
        assertThrowsIllegal { DlDecoder.decode(bytes.copyOf().also { it[2] = 0x7f }) }
    }

    @Test
    fun fuzzOpCountMismatch() {
        val bytes = firstCaseBytes()
        // opCount menor que el real → quedan bytes sin consumir.
        assertThrowsIllegal { DlDecoder.decode(bytes.copyOf().also { it[11] = 1 }) }
        // opCount mayor → underflow a mitad de op.
        assertThrowsIllegal { DlDecoder.decode(bytes.copyOf().also { it[11] = 0x7f }) }
    }

    @Test
    fun fuzzUnknownOpcode() {
        val bytes = firstCaseBytes()
        // Byte 12 = primer opcode; un opcode inexistente rechaza el frame.
        assertThrowsIllegal { DlDecoder.decode(bytes.copyOf().also { it[12] = 0x7f }) }
        assertThrowsIllegal { DlDecoder.decode(bytes.copyOf().also { it[12] = 0x00 }) }
    }

    @Test
    fun fuzzNegativeStringLength() {
        val bytes = firstCaseBytes()
        // op0 create-node: u8 opcode@12 · i32 id@13 · u16 len@17 —
        // len 0xFFFF excede el resto del buffer.
        assertThrowsIllegal {
            DlDecoder.decode(
                    bytes.copyOf().also {
                        it[17] = 0xFF.toByte()
                        it[18] = 0xFF.toByte()
                    }
            )
        }
    }

    @Test
    fun fuzzMalformedJsonFailsBeforeApply() {
        // update-props con JSON malformado — el decoder lo parsea en
        // validación: rechaza el frame, no devuelve ops a medias.
        val bad = ByteArray(12 + 1 + 4 + 4 + 4)
        bad[0] = 0x45
        bad[1] = 0x4C
        bad[2] = DL_ABI_VERSION.toByte()
        bad[11] = 1 // opCount=1
        bad[12] = 4 // update-props
        bad[13] = 0
        bad[14] = 0
        bad[15] = 0
        bad[16] = 9 // id=9
        bad[17] = 0
        bad[18] = 0
        bad[19] = 0
        bad[20] = 4 // len=4
        bad[21] = '{'.code.toByte()
        bad[22] = '?'.code.toByte()
        bad[23] = '?'.code.toByte()
        bad[24] = '?'.code.toByte()
        assertThrowsIllegal { DlDecoder.decode(bad) }
    }
}
