// @elurjs/i18n — variante web del módulo "i18n" (ADR-0082, spec §15).
// Es el `fallback.web` declarado por i18nModuleDef: al importarse se
// auto-registra vía registerWebModule — equivalente web al
// `registry.register(ElurI18nModule(ctx))` del composition root
// Android. La app la incluye con `import "@elurjs/i18n/web"` en su
// entry web (o el bundler la resuelve desde el manifest).
//
// Mismo contrato que ElurI18nModule.kt: comando "info" →
// {locales, tzOffsetMinutes} con tz en minutos A SUMAR a UTC
// (getTimezoneOffset devuelve el signo inverso). Sin Intl completo:
// el formateo sigue en JS puro (createI18n) — este módulo solo aporta
// los dos datos que la app no puede derivar del def.

import { registerWebModule } from "../../../src/native/webModule";
import { I18N_MODULE } from "./host";

declare const navigator: { languages?: readonly string[]; language?: string };

registerWebModule({
    name: I18N_MODULE,
    onCommand(_callId, command, _argsJson, reply) {
        if (command !== "info") {
            reply.err("unknown_command", "comando desconocido: " + command);
            return;
        }
        const nav = typeof navigator !== "undefined" ? navigator : null;
        const locales = nav?.languages?.length
            ? Array.from(nav.languages)
            : [nav?.language ?? "en-US"];
        reply.ok(JSON.stringify({
            locales,
            tzOffsetMinutes: -new Date().getTimezoneOffset(),
        }));
    },
});
