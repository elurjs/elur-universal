// Entry Android del vertical (R7.5) — declara el módulo i18n
// (optional: sin binding el host, la app renderiza con fallback y la
// procedencia es visible) y el contrato de estado: expenses
// serializan al ElurStateModule tras cada commit de nav y se
// restauran si el proceso muere.

import { mountEmbeddedApp } from "../../src/app/embedded";
import { createVerticalApp, i18nSlot, stateBridge, MESSAGES } from "./app";
import { createI18n, i18nModuleDef } from "@elurjs/i18n";

const mount = mountEmbeddedApp(createVerticalApp(), {
    modules: { optional: [i18nModuleDef] },
    state: stateBridge,
});
mount.host.flush();

void mount.ready.then(async () => {
    const svc = await createI18n({
        module: mount.modules["i18n"],
        messages: MESSAGES,
        fallbackLocale: "en-US",
    });
    i18nSlot.value = svc;
    mount.host.flush();
});
