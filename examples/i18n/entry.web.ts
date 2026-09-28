// Entry web del ejemplo i18n — mismo consumidor sobre la variante
// web del módulo (ADR-0082): `import "@elurjs/i18n/web"` registra la
// implementación JS vía registerWebModule y la negociación de
// mountWebApp entrega un handle real — mismo shape de entry que en
// Android, la app no se entera de la plataforma.

import { mountWebApp } from "../../src/app/web";
import { createI18nApp, i18nSlot, MESSAGES } from "./app";
import { createI18n, i18nModuleDef } from "@elurjs/i18n";
import "@elurjs/i18n/web";

const container = document.getElementById("root")!;

void mountWebApp(createI18nApp(), container, {
    modules: { optional: [i18nModuleDef] },
}).then(async (mount) => {
    const entry = mount.modules["i18n"];
    const svc = await createI18n({
        module: entry,
        messages: MESSAGES,
        fallbackLocale: "en-US",
    });
    i18nSlot.value = {
        svc,
        source: entry && "invoke" in entry ? "host" : "fallback",
    };
});
