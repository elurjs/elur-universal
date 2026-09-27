// tests/tck/platform-entry.ts — composition root del TCK de plataforma.
// Usa el modelo público de app (U16/ADR-0070): mountEmbeddedApp lee la cap
// native-list del host y monta el documento — sin wiring a mano.
// U20/ADR-0074/ADR-0078: i18n es librería — la app declara el módulo en
// services.modules.optional, el handshake lo verifica en el host, y
// createI18n negocia locales+tz por el handle entregado. Tras `ready`
// las señales del carril se rellenan con los valores formateados
// (corpus ECMA-402 del perfil).

import { mountEmbeddedApp } from "../../src/app/embedded";
import { createI18n, i18nModuleDef } from "@elurjs/i18n";
import {
    createPlatformTckApp,
    i18nLocale, i18nNum, i18nDate, i18nPlural, i18nDir,
} from "./platform";

const { host, ready, modules } = mountEmbeddedApp(createPlatformTckApp(), {
    modules: { optional: [i18nModuleDef] },
});
ready.then(async () => {
    const i18n = await createI18n({
        module: modules["i18n"],
        messages: {
            "en-US": { items: "{n, plural, one{# item} other{# items}}" },
            "es-ES": { items: "{n, plural, one{# ítem} other{# ítems}}" },
            "ar-EG": { items: "{n, plural, few{# عناصر} other{# عنصر}}" },
        },
        fallbackLocale: "en-US",
    });
    i18nLocale.value = i18n.locale();
    i18nNum.value = i18n.number(1234567.891);
    i18nDate.value = i18n.date(Date.UTC(2026, 8, 25, 14, 30, 45), { dateStyle: "medium" });
    i18nPlural.value = i18n.t("items", { n: 2 });
    i18nDir.value = i18n.dir();
});
host.flush();
