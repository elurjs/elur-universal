package com.elur.universal

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.json.JSONArray
import org.json.JSONObject

/**
 * Decoder puro del Display List binario — spec: src/transport/format.ts (ABI v8, ADR-0060) +
 * ADR-0069 (U15).
 *
 * Separar parseo de apply (ElurRenderer) da dos garantías:
 * - El frame se decodifica ENTERO antes de mutar — un payload corrupto (longitudes, opcode
 * desconocido, JSON malformado, consumo no exacto) falla sin dejar ops aplicadas a medias (R3.8).
 * - El decoder corre en JVM tests contra el corpus común tests/wire/corpus.json — el mismo stream
 * verificado byte a byte con los encoders JS/QuickJS/JSI en enc-parity.
 */
sealed class WireOp {
    data class CreateNode(val id: Int, val type: String) : WireOp()
    data class UpdateText(val id: Int, val value: String) : WireOp()

    /**
     * Entradas tipadas (ABI v5, ADR-0050): Double | String | JSONObject.NULL (tag 2 — retira la
     * clave). LinkedHashMap conserva el orden del wire.
     */
    data class UpdateStyle(val id: Int, val style: Map<String, Any>) : WireOp()
    data class UpdateProps(val id: Int, val props: JSONObject) : WireOp()
    data class InsertChild(val parentId: Int, val childId: Int, val index: Int) : WireOp()
    data class RemoveChild(val parentId: Int, val childId: Int) : WireOp()
    data class MoveChild(val parentId: Int, val childId: Int, val index: Int) : WireOp()
    data class DeleteNode(val id: Int) : WireOp()

    /**
     * `payload` = contexto del attach (JSON objeto, ABI v6/ADR-0054) — se mergea en `data` del
     * envelope al despachar.
     */
    data class AttachEvent(
            val id: Int,
            val event: String,
            val handler: String,
            val continuous: Boolean,
            val payload: String?
    ) : WireOp()
    data class DetachEvent(val id: Int, val event: String) : WireOp()

    /**
     * ADR-0032: el tramo nav lleva el estado post-commit autoritativo (depth, navV, stack base→top)
     * — el host no infiere por deltas.
     */
    data class NavPush(
            val shellId: String,
            val entryId: String,
            val transition: Int,
            val depth: Int,
            val navV: Int,
            val stack: List<String>
    ) : WireOp()
    data class NavPop(
            val shellId: String,
            val entryId: String,
            val transition: Int,
            val depth: Int,
            val navV: Int,
            val stack: List<String>
    ) : WireOp()
    data class NavReplace(
            val shellId: String,
            val fromId: String,
            val toId: String,
            val transition: Int,
            val depth: Int,
            val navV: Int,
            val stack: List<String>
    ) : WireOp()

    data class CreatePlatformView(
            val id: Int,
            val module: String,
            val view: String,
            val props: JSONObject?
    ) : WireOp()
    data class UpdatePlatformViewProps(val id: Int, val props: JSONObject) : WireOp()
    data class SetPlatformViewVisible(val id: Int, val visible: Boolean) : WireOp()
    data class Layout(val id: Int, val x: Float, val y: Float, val w: Float, val h: Float) :
            WireOp()

    // ADR-0054/0060 — ops de lista nativa (nivel item).
    data class SetListTemplate(val id: Int, val rowHeight: Double, val template: JSONObject) :
            WireOp()
    data class SetListItems(val id: Int, val items: JSONArray) : WireOp()

    /**
     * `items` vacío = splice puro de borrado (el encoder emite "" sin items — el decoder lo
     * normaliza a array vacío).
     */
    data class ListSplice(val id: Int, val index: Int, val removeCount: Int, val items: JSONArray) :
            WireOp()
    data class ListUpdate(
            val id: Int,
            val key: String,
            val fields: JSONObject,
            val removed: JSONArray
    ) : WireOp()
    data class ListMove(val id: Int, val from: Int, val to: Int) : WireOp()

    /** ADR-0057: reset de estado efímero antes del rebind de pool. */
    data class ResetNode(val id: Int) : WireOp()

    /**
     * ADR-0108 (ABI v9) — a11y como op dedicada: entradas tipadas como update-style + tag
     * 3=Boolean. Valores: Double | String | Boolean | JSONObject.NULL (retirada de clave).
     * Vocabulario normativo: src/ir/semantics.ts (SEMANTIC_PROPS).
     */
    data class UpdateSemantics(val id: Int, val semantics: Map<String, Any>) : WireOp()
}

class DecodedFrame(val frame: Int, val ops: List<WireOp>)

object DlDecoder {

    const val MAGIC_HI = 0x45 // 'E'
    const val MAGIC_LO = 0x4C // 'L'
    const val HEADER_SIZE = 12 // magic(2) + abi(1) + flags(1) + i32 frame + i32 count

    /**
     * Decodifica el frame completo o lanza IllegalArgumentException — nunca devuelve un frame
     * aplicado a medias.
     */
    fun decode(data: ByteArray): DecodedFrame {
        require(data.size >= HEADER_SIZE) { "display list: ${data.size}B < header $HEADER_SIZE" }
        val buf = ByteBuffer.wrap(data).order(ByteOrder.BIG_ENDIAN)
        val magicHi = buf.get().toInt() and 0xFF
        val magicLo = buf.get().toInt() and 0xFF
        val abiVersion = buf.get().toInt() and 0xFF
        buf.get() // flags — reservado
        require(magicHi == MAGIC_HI && magicLo == MAGIC_LO) { "display list: magic inválido" }
        require(abiVersion == DL_ABI_VERSION) {
            "display list: abiVersion=$abiVersion != $DL_ABI_VERSION"
        }
        val frame = buf.getInt()
        val opCount = buf.getInt()
        require(opCount >= 0) { "opCount negativo: $opCount" }

        val ops = ArrayList<WireOp>(opCount)
        try {
            for (i in 0 until opCount) ops.add(readOp(buf))
        } catch (e: RuntimeException) {
            throw IllegalArgumentException(
                    "display list: frame corrupto (opCount=$opCount) — ${e.message}",
                    e
            )
        }
        require(!buf.hasRemaining()) { "${buf.remaining()} bytes sin consumir" }
        return DecodedFrame(frame, ops)
    }

    private fun readOp(buf: ByteBuffer): WireOp {
        return when (val opCode = buf.get().toInt() and 0xFF) {
            1 -> WireOp.CreateNode(buf.getInt(), readStr16(buf))
            2 -> WireOp.UpdateText(buf.getInt(), readStr32(buf))
            3 -> WireOp.UpdateStyle(buf.getInt(), readStyleEntries(buf))
            4 -> WireOp.UpdateProps(buf.getInt(), readJsonObject(buf))
            5 -> WireOp.InsertChild(buf.getInt(), buf.getInt(), buf.getInt())
            6 -> WireOp.RemoveChild(buf.getInt(), buf.getInt())
            7 -> WireOp.MoveChild(buf.getInt(), buf.getInt(), buf.getInt())
            8 -> WireOp.DeleteNode(buf.getInt())
            9 -> {
                val id = buf.getInt()
                val event = readStr16(buf)
                val handler = readStr16(buf)
                val continuous = buf.get().toInt() == 1 // u8 class (ADR-0034)
                // ABI v6 (ADR-0054): u8 hasPayload · str32 payload?
                val payload = if (buf.get().toInt() == 1) readStr32(buf) else null
                WireOp.AttachEvent(id, event, handler, continuous, payload)
            }
            10 -> WireOp.DetachEvent(buf.getInt(), readStr16(buf))
            11 -> {
                // nav-push: str16 shellId · str16 entryId · u8 transition · navState
                val shellId = readStr16(buf)
                val entryId = readStr16(buf)
                val transition = buf.get().toInt()
                val nav = readNavState(buf)
                WireOp.NavPush(shellId, entryId, transition, nav.depth, nav.navV, nav.stack)
            }
            12 -> {
                val shellId = readStr16(buf)
                val entryId = readStr16(buf)
                val transition = buf.get().toInt()
                val nav = readNavState(buf)
                WireOp.NavPop(shellId, entryId, transition, nav.depth, nav.navV, nav.stack)
            }
            13 -> {
                val shellId = readStr16(buf)
                val fromId = readStr16(buf)
                val toId = readStr16(buf)
                val transition = buf.get().toInt()
                val nav = readNavState(buf)
                WireOp.NavReplace(shellId, fromId, toId, transition, nav.depth, nav.navV, nav.stack)
            }
            14 -> {
                val id = buf.getInt()
                val module = readStr16(buf)
                val view = readStr16(buf)
                val propsJson = readStr32(buf)
                WireOp.CreatePlatformView(
                        id,
                        module,
                        view,
                        if (propsJson.isEmpty()) null else JSONObject(propsJson)
                )
            }
            15 -> WireOp.UpdatePlatformViewProps(buf.getInt(), readJsonObject(buf))
            16 -> WireOp.SetPlatformViewVisible(buf.getInt(), buf.get().toInt() != 0)
            17 ->
                    WireOp.Layout(
                            buf.getInt(),
                            buf.getFloat(),
                            buf.getFloat(),
                            buf.getFloat(),
                            buf.getFloat()
                    )
            18 -> {
                val id = buf.getInt()
                val rowHeight = buf.getDouble()
                WireOp.SetListTemplate(id, rowHeight, readJsonObject(buf))
            }
            19 -> WireOp.SetListItems(buf.getInt(), readJsonArray(buf))
            20 -> {
                val id = buf.getInt()
                val index = buf.getInt()
                val removeCount = buf.getInt()
                val itemsJson = readStr32(buf)
                WireOp.ListSplice(
                        id,
                        index,
                        removeCount,
                        if (itemsJson.isEmpty()) JSONArray() else JSONArray(itemsJson)
                )
            }
            21 -> {
                // ABI v8 (ADR-0060): fieldsJson + removedJson
                val id = buf.getInt()
                val key = readStr16(buf)
                val fields = readJsonObject(buf)
                val removed = readJsonArray(buf)
                WireOp.ListUpdate(id, key, fields, removed)
            }
            22 -> WireOp.ListMove(buf.getInt(), buf.getInt(), buf.getInt())
            23 -> WireOp.ResetNode(buf.getInt())
            24 -> WireOp.UpdateSemantics(buf.getInt(), readSemanticEntries(buf))
            else -> throw IllegalArgumentException("opcode desconocido: $opCode")
        }
    }

    private fun readStr16(buf: ByteBuffer): String {
        val len = buf.getShort().toInt() and 0xFFFF
        require(len <= buf.remaining()) { "str16 len=$len > remaining=${buf.remaining()}" }
        val bytes = ByteArray(len)
        buf.get(bytes)
        return String(bytes, Charsets.UTF_8)
    }

    private fun readStr32(buf: ByteBuffer): String {
        val len = buf.getInt()
        require(len >= 0 && len <= buf.remaining()) {
            "str32 len=$len > remaining=${buf.remaining()}"
        }
        val bytes = ByteArray(len)
        buf.get(bytes)
        return String(bytes, Charsets.UTF_8)
    }

    /**
     * Los payloads JSON se parsean en decode — un JSON malformado rechaza el frame entero antes de
     * mutar nada (U15).
     */
    private fun readJsonObject(buf: ByteBuffer): JSONObject {
        val s = readStr32(buf)
        try {
            return JSONObject(s)
        } catch (e: Exception) {
            throw IllegalArgumentException("json object malformado: ${e.message}", e)
        }
    }

    private fun readJsonArray(buf: ByteBuffer): JSONArray {
        val s = readStr32(buf)
        try {
            return JSONArray(s)
        } catch (e: Exception) {
            throw IllegalArgumentException("json array malformado: ${e.message}", e)
        }
    }

    private fun readStyleEntries(buf: ByteBuffer): Map<String, Any> {
        val count = buf.getInt()
        require(count >= 0) { "update-style count=$count" }
        val map = LinkedHashMap<String, Any>(count)
        for (e in 0 until count) {
            val key = readStr16(buf)
            when (buf.get().toInt() and 0xFF) {
                0 -> map[key] = buf.getDouble()
                1 -> map[key] = readStr16(buf)
                // tag 2 = null → retira la clave (transforms);
                // JSONObject.NULL conserva la semántica previa.
                2 -> map[key] = JSONObject.NULL
                else -> throw IllegalArgumentException("update-style: tag desconocido")
            }
        }
        return map
    }

    /** ADR-0108: mismo esquema tipado que update-style + tag 3=Boolean. */
    private fun readSemanticEntries(buf: ByteBuffer): Map<String, Any> {
        val count = buf.getInt()
        require(count >= 0) { "update-semantics count=$count" }
        val map = LinkedHashMap<String, Any>(count)
        for (e in 0 until count) {
            val key = readStr16(buf)
            when (buf.get().toInt() and 0xFF) {
                0 -> map[key] = buf.getDouble()
                1 -> map[key] = readStr16(buf)
                2 -> map[key] = JSONObject.NULL
                3 -> map[key] = (buf.get().toInt() != 0)
                else -> throw IllegalArgumentException("update-semantics: tag desconocido")
            }
        }
        return map
    }

    private class NavState(val depth: Int, val navV: Int, val stack: List<String>)

    private fun readNavState(buf: ByteBuffer): NavState {
        val depth = buf.getShort().toInt() and 0xFFFF
        val navV = buf.get().toInt() and 0xFF
        val n = buf.get().toInt() and 0xFF
        val ids = ArrayList<String>(n)
        for (i in 0 until n) ids.add(readStr16(buf))
        return NavState(depth, navV, ids)
    }
}
