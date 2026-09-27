package com.elurjs.i18n

import android.content.Context
import android.os.Build
import com.elur.universal.ElurModule
import com.elur.universal.ModuleReply
import java.util.Locale
import java.util.TimeZone
import org.json.JSONArray
import org.json.JSONObject

// Módulo nativo "i18n" de @elurjs/i18n (U20/ADR-0074, ADR-0078): vive
// con el paquete, no con el framework — la app que lo declara en
// services.modules lo registra explícitamente en su composition root.
// El host aporta los dos datos que JS no puede derivar — preferencia
// de locale del sistema (BCP-47 en orden) y offset de zona horaria en
// minutos a sumar a UTC. El formateo permanece en JS (createI18n,
// perfil CLDR embebido) — este módulo no formatea: delegar strings
// completos abriría divergencia por la versión de ICU del dispositivo.
class ElurI18nModule(private val context: Context) : ElurModule {
    override val name = "i18n"

    override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
        when (command) {
            "info" -> reply.ok(infoJson().toString())
            else -> reply.err("unknown_command", "comando desconocido: $command")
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
        return JSONObject().put("locales", locales).put("tzOffsetMinutes", offsetMin)
    }
}
