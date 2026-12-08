package com.elur.universal

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicReference

/**
 * ADR-0242 — módulo nativo Android `auth_session` para OAuth 2.0 + PKCE.
 * Lanza la URL de autorización en Chrome Custom Tabs (vía extra estándar
 * `android.support.customtabs.extra.SESSION`, sin exigir dependencia externa)
 * con fallback al navegador del sistema, y resuelve la invocación cuando
 * `MainActivity.onNewIntent` entrega el deep link con `callbackScheme://...`.
 */
class ElurAuthSessionModule(private val context: Context) : ElurModule {
    override val name: String = "auth_session"

    private data class PendingAuth(
        val callbackScheme: String,
        val reply: ModuleReply,
    )

    override fun onCommand(id: Int, command: String, argsJson: String, reply: ModuleReply) {
        if (command != "open") {
            reply.err("unsupported", "comando auth_session desconocido: $command")
            return
        }
        try {
            val args = if (argsJson.isBlank()) JSONObject() else JSONObject(argsJson)
            val url = args.optString("url", "")
            val scheme = args.optString("callbackScheme", "")
            if (url.isBlank() || scheme.isBlank()) {
                reply.err("invalid_args", "url y callbackScheme son obligatorios")
                return
            }
            val parsed = Uri.parse(url)
            val proto = parsed.scheme?.lowercase() ?: ""
            val host = parsed.host?.lowercase() ?: ""
            val allowedLocalHttp = proto == "http" &&
                (host == "localhost" || host == "127.0.0.1" || host == "10.0.2.2")
            if (proto != "https" && !allowedLocalHttp) {
                reply.err("invalid_args", "url OAuth debe usar esquema https:// (o http:// loopback)")
                return
            }
            pending.getAndSet(PendingAuth(scheme, reply))?.let { prev ->
                prev.reply.ok("{\"type\":\"cancel\",\"callbackUrl\":null}")
            }
            val intent = Intent(Intent.ACTION_VIEW, parsed).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                // Protocolo estándar Custom Tabs sin requerir dependencia androidx.browser.
                val extras = Bundle().apply {
                    putBinder("android.support.customtabs.extra.SESSION", null)
                }
                putExtras(extras)
            }
            context.startActivity(intent)
        } catch (t: Throwable) {
            pending.set(null)
            reply.err("internal", t.message ?: "error lanzando sesión OAuth")
        }
    }

    companion object {
        private val pending = AtomicReference<PendingAuth?>(null)

        /** Invocado por MainActivity al recibir un deep link (`scheme://...`).
         *  Devuelve `true` si la URL fue consumida por una sesión OAuth activa. */
        fun handleDeepLink(url: String): Boolean {
            val cur = pending.get() ?: return false
            val prefix = "${cur.callbackScheme}:"
            if (!url.startsWith(prefix, ignoreCase = true)) return false
            if (pending.compareAndSet(cur, null)) {
                val out = JSONObject()
                    .put("type", "success")
                    .put("callbackUrl", url)
                cur.reply.ok(out.toString())
                return true
            }
            return false
        }

        /** Cancela una sesión pendiente (p.ej. si el usuario vuelve sin completar login). */
        fun cancelPendingIfResumed() {
            pending.getAndSet(null)?.let { cur ->
                cur.reply.ok("{\"type\":\"cancel\",\"callbackUrl\":null}")
            }
        }
    }
}
