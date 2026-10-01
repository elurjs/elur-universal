// Entry único del ejemplo i18n (ADR-0100/0101): importar el paquete
// auto-declara su módulo (y en web auto-registra la variante JS por
// index.web.ts); mountApp resuelve la plataforma en build. La app
// muestra la procedencia del servicio (host vs fallback).

import { mountApp } from "../../src/app/mount";
import { createI18nApp, i18nSlot, MESSAGES } from "./app";
import { createI18n } from "@elurjs/i18n";

void mountApp(createI18nApp()).then(async (mount) => {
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
    mount.host?.flush();
});
