// Cliente web hidratado: registra las variantes web de kv y location,
// las negocia (publica el registro ambient, ADR-0099) y conecta el
// estado. Idempotente — cada pantalla lo invoca al montarse.
import "@elurjs/kv/web";
import "@elurjs/location/web";
import { kvModuleDef } from "@elurjs/kv";
import { locationModuleDef } from "@elurjs/location";
import { createWebModuleRuntime } from "../../src/native/webModule";
import { connectStore, now } from "./state";

let started = false;

export function startPlatformServices(): void {
    if (started || typeof window === "undefined") return;
    started = true;
    setTimeout(async () => {
        await createWebModuleRuntime().negotiate({ optional: [kvModuleDef, locationModuleDef] });
        await connectStore();
        setInterval(() => { now.value = Date.now(); }, 30_000);
    }, 0);
}
