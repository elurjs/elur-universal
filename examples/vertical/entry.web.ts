// Entry web del vertical — mismo source que Android: las variantes
// web de los módulos se auto-registran y la negociación es la misma.

import { mountWebApp } from "../../src/app/web";
import {
    createVerticalApp, i18nSlot, kvSlot, locationSlot,
    hydrateExpensesFromKv, MESSAGES,
} from "./app";
import { createI18n, i18nModuleDef } from "@elurjs/i18n";
import "@elurjs/i18n/web";
import { createKvStore, kvModuleDef } from "@elurjs/kv";
import "@elurjs/kv/web";
import { locationModuleDef } from "@elurjs/location";
import "@elurjs/location/web";

const container = document.getElementById("root")!;

void mountWebApp(createVerticalApp(), container, {
    modules: { optional: [i18nModuleDef, kvModuleDef, locationModuleDef] },
}).then(async (mount) => {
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
});
