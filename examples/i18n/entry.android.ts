// Entry Android del ejemplo i18n — composition root del consumidor
// (R7.8): declara el módulo en services.modules.optional, espera
// mount.ready y crea el servicio con la entrada negociada — handle
// vivo si el host registró ElurI18nModule, sentinel si no. La app
// formatea en ambos casos; la procedencia se muestra en pantalla.

import { mountEmbeddedApp } from "../../src/app/embedded";
import { createI18nApp, i18nSlot, MESSAGES } from "./app";
import { createI18n, i18nModuleDef } from "@elurjs/i18n";

const mount = mountEmbeddedApp(createI18nApp(), {
    modules: { optional: [i18nModuleDef] },
});
mount.host.flush();

void mount.ready.then(async () => {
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
    mount.host.flush();
});
