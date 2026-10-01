package com.elur.universal

import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Codec binario `elur.binary-codec` (ADR-0106) — espejo exacto de
 * src/native/binaryCodec.ts. Transporte: bytes por la región ring CESM,
 * marcador `{"$bin":region,"len":N}` por el canal de Commands.
 * Tag u8 + payload LE: 0=null 1=false 2=true 3=f64 4=string(u32+utf8)
 * 5=array(u32+items) 6=object(u32+(u16klen+utf8key+val)*).
 */
object BinaryCodec {

    class Malformed(msg: String) : Exception("[bincodec] $msg")

    /** bytes → valor JSONObject-compatible (JSONObject/JSONArray/
     *  String/Double/Boolean/JSONObject.NULL). */
    fun decode(b: ByteArray): Any? {
        val buf = ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN)
        val v = readVal(buf, 0)
        if (buf.hasRemaining()) throw Malformed("trailing bytes tras el valor raíz")
        return v
    }

    /** JSONObject/JSONArray/primitiva → bytes. null si hay valores no
     *  representables (el caller cae a JSON — degradación graceful). */
    fun encode(v: Any?): ByteArray? {
        val out = java.io.ByteArrayOutputStream(256)
        return try {
            if (writeVal(v, out, 0)) out.toByteArray() else null
        } catch (t: Throwable) {
            null
        }
    }

    private fun readVal(buf: ByteBuffer, depth: Int): Any? {
        if (depth > 64) throw Malformed("profundidad máxima")
        if (!buf.hasRemaining()) throw Malformed("fin de buffer")
        return when (val tag = buf.get().toInt() and 0xFF) {
            0 -> JSONObject.NULL
            1 -> false
            2 -> true
            3 -> buf.double
            4 -> {
                val len = buf.int
                if (len < 0 || buf.remaining() < len) throw Malformed("string truncado")
                val s = ByteArray(len).also { buf.get(it) }
                String(s, Charsets.UTF_8)
            }
            5 -> {
                val n = buf.int
                if (n < 0) throw Malformed("array len negativo")
                JSONArray().also { a -> repeat(n) { a.put(readVal(buf, depth + 1)) } }
            }
            6 -> {
                val n = buf.int
                if (n < 0) throw Malformed("object len negativo")
                JSONObject().also { o ->
                    repeat(n) {
                        val klen = buf.short.toInt() and 0xFFFF
                        if (buf.remaining() < klen) throw Malformed("key truncada")
                        val kb = ByteArray(klen).also { buf.get(it) }
                        o.put(String(kb, Charsets.UTF_8), readVal(buf, depth + 1))
                    }
                }
            }
            else -> throw Malformed("tag desconocido $tag")
        }
    }

    private fun writeVal(v: Any?, out: java.io.ByteArrayOutputStream, depth: Int): Boolean {
        if (depth > 64) return false
        when (v) {
            null, JSONObject.NULL -> out.write(0)
            is Boolean -> out.write(if (v) 2 else 1)
            is Number -> {
                out.write(3)
                val bb = ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN)
                bb.putDouble(v.toDouble())
                out.write(bb.array())
            }
            is String -> {
                out.write(4)
                val b = v.toByteArray(Charsets.UTF_8)
                writeU32(out, b.size)
                out.write(b)
            }
            is JSONArray -> {
                out.write(5)
                writeU32(out, v.length())
                for (i in 0 until v.length()) {
                    if (!writeVal(v.get(i), out, depth + 1)) return false
                }
            }
            is JSONObject -> {
                out.write(6)
                writeU32(out, v.length())
                val it = v.keys()
                while (it.hasNext()) {
                    val k = it.next()
                    val kb = k.toByteArray(Charsets.UTF_8)
                    if (kb.size > 0xFFFF) return false
                    out.write(kb.size and 0xFF)
                    out.write((kb.size ushr 8) and 0xFF)
                    out.write(kb)
                    if (!writeVal(v.get(k), out, depth + 1)) return false
                }
            }
            else -> return false // tipos fuera del modelo JSON — no representable
        }
        return true
    }

    private fun writeU32(out: java.io.ByteArrayOutputStream, v: Int) {
        out.write(v and 0xFF); out.write((v ushr 8) and 0xFF)
        out.write((v ushr 16) and 0xFF); out.write((v ushr 24) and 0xFF)
    }
}
