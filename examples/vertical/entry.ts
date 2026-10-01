// Entry único del vertical (ADR-0100/0101): los tres módulos se
// auto-declaran al importar los paquetes (en web además se
// auto-registra la variante JS); `state` conecta la persistencia del
// snapshot en nativo (web lo ignora).

import { mountApp } from "../../src/app/mount";
import {
    createVerticalApp, i18nSlot, kvSlot, locationSlot,
    hydrateExpensesFromKv, stateBridge, MESSAGES,
} from "./app";
import { createI18n } from "@elurjs/i18n";
import { createKvStore } from "@elurjs/kv";

void mountApp(createVerticalApp(), { state: stateBridge }).then(
    async (mount) => {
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
        mount.host?.flush();
    });
