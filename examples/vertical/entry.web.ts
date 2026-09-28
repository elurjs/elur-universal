// Entry web del vertical — mismo source que Android: la variante web
// del módulo se auto-registra y la negociación es la misma.

import { mountWebApp } from "../../src/app/web";
import { createVerticalApp, i18nSlot, MESSAGES } from "./app";
import { createI18n, i18nModuleDef } from "@elurjs/i18n";
import "@elurjs/i18n/web";

const container = document.getElementById("root")!;

void mountWebApp(createVerticalApp(), container, {
    modules: { optional: [i18nModuleDef] },
}).then(async (mount) => {
    const svc = await createI18n({
        module: mount.modules["i18n"],
        messages: MESSAGES,
        fallbackLocale: "en-US",
    });
    i18nSlot.value = svc;
});
