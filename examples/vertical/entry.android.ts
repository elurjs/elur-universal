// Entry Android del vertical (R7.5) — declara los módulos i18n y kv
// (optional: sin binding host, la app renderiza con fallback y la
// procedencia es visible) y el contrato de estado: expenses
// serializan al ElurStateModule tras cada commit de nav y se
// restauran si el proceso muere. El kv es persistencia local REAL
// (SharedPreferences) — sobrevive incluso a un boot sin snapshot.

import { mountEmbeddedApp } from "../../src/app/embedded";
import {
    createVerticalApp, i18nSlot, kvSlot, locationSlot,
    hydrateExpensesFromKv, stateBridge, MESSAGES,
} from "./app";
import { createI18n, i18nModuleDef } from "@elurjs/i18n";
import { createKvStore, kvModuleDef } from "@elurjs/kv";
import { locationModuleDef } from "@elurjs/location";

const mount = mountEmbeddedApp(createVerticalApp(), {
    modules: { optional: [i18nModuleDef, kvModuleDef, locationModuleDef] },
    state: stateBridge,
});
mount.host.flush();

void mount.ready.then(async () => {
    const [svc, store] = await Promise.all([
        createI18n({
            module: mount.modules["i18n"],
            messages: MESSAGES,
            fallbackLocale: "en-US",
        }),
        createKvStore(mount.modules["kv"]),
    ]);
    i18nSlot.value = svc;
    locationSlot.value = mount.modules["location"] ?? null;
    if (store) {
        kvSlot.value = store;
        await hydrateExpensesFromKv(store);
    }
    mount.host.flush();
});
