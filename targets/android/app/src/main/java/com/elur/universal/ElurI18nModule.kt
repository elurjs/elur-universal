package com.elur.universal

import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.TimeZone

// Módulo nativo "i18n" (U20/ADR-0074): el host aporta los dos datos que
// JS no puede derivar — preferencia de locale del sistema (BCP-47 en
// orden) y offset de zona horaria en minutos a sumar a UTC. El formateo
// permanece en JS (createI18n, perfil CLDR embebido) — este módulo no
// formatea: delegar strings completos abriría divergencia por la versión
// de ICU del dispositivo.
class ElurI18nModule(private val context: Context) : ElurModule {
    override val name = "i18n"

    override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
        when (command) {
            "info" -> reply.ok(infoJson().toString())
            else -> reply.err("ENOENT", "comando desconocido: $command")
        }
    }

    private fun infoJson(): JSONObject {
        val locales = JSONArray()
        if (Build.VERSION.SDK_INT >= 24) {
            val list = context.resources.configuration.locales
            for (i in 0 until list.size()) {
                if (!list.get(i).toLanguageTag().isNullOrEmpty()) {
                    locales.put(list.get(i).toLanguageTag())
                }
            }
        } else {
            @Suppress("DEPRECATION")
            val l = context.resources.configuration.locale ?: Locale.getDefault()
            locales.put(l.toLanguageTag())
        }
        if (locales.length() == 0) locales.put(Locale.getDefault().toLanguageTag())
        val tz = TimeZone.getDefault()
        val offsetMin = tz.getOffset(System.currentTimeMillis()) / 60000
        return JSONObject()
            .put("locales", locales)
            .put("tzOffsetMinutes", offsetMin)
    }
}
