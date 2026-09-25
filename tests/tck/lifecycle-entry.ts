// tests/tck/lifecycle-entry.ts — composition root del carril U21.
// Declara services.state: save() emite el marcador fijo "saved-session"
// tras cada commit de nav; restore() lo siembra en la señal — el TCK
// distingue restauración real ("estado:saved-session") de boot fresco
// ("estado:none") tras force-stop + relaunch.

import { mountEmbeddedApp } from "../../src/app/embedded";
import { createLifecycleApp, restoredTag } from "./lifecycle";

const { host } = mountEmbeddedApp(createLifecycleApp(), {
    state: {
        save: () => ({ origin: "saved-session" }),
        restore: (s) => {
            const tag = (s as { origin?: string } | null)?.origin;
            restoredTag.value = typeof tag === "string" ? tag : "none";
        },
    },
});
host.flush();
