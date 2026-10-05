// Composition root nativo de Mareas: importar @elurjs/kv y
// @elurjs/location (vía state.ts) los declara; mountApp los negocia y
// el estado se conecta al store en cuanto el host responde.
import { mountApp } from "../../src/app/mount";
import { createMareasApp } from "./app";
import { connectStore } from "./state";

void mountApp(createMareasApp()).then(async (mount) => {
    await connectStore();
    mount.host?.flush();
});
