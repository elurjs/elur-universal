// @elurjs/location — geolocalización one-shot sobre el contrato de
// módulos (ADR-0076). Tercer paquete de dominio: el primero que
// declara `permissions` — ACCESS_COARSE_LOCATION es `dangerous` en
// Android y el binding pide el runtime permission vía
// ElurPermissionGate del host antes de tocar LocationManager.
//
// CONTRATO:
//
//   const mount = mountEmbeddedApp(app, {
//       modules: { optional: [locationModuleDef] },
//   });
//   const fix = await locate();
//   // fix: {lat,lng,accuracy} | "denied" | "unavailable" | null
//   // entry omitido → handle ambient del mount (ADR-0099); pasarlo
//   // explícito (mount.modules["location"]) sigue valiendo en tests.
//
// Semántica: una sola lectura — `locate` pide el último fix conocido
// (NETWORK_PROVIDER primero; GPS si el sistema lo tiene). El permiso
// viaja en el def (`permissions`) → `elur.plugin.json` → el host lo
// materializa en el manifest de la app. La negativa del usuario se
// reporta como error wire `permission_denied` (§8) — el cliente lo
// mapea a "denied", module-not-found/unavailable → null/"unavailable".

import type {
    ModuleEntry,
    ModuleHandle,
    NativeModuleDef,
} from "../../../src/native/module";
import { declareModule, NATIVE_ABI_VERSION, resolveModule } from "../../../src/native/module";

export const LOCATION_MODULE = "location";

export const locationModuleDef: NativeModuleDef = {
    name: LOCATION_MODULE,
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["geo"],
    platforms: ["android", "web", "linux"],
    fallback: { web: "./src/web.ts" },
    permissions: [
        {
            id: "coarse-location",
            required: true,
            android: "android.permission.ACCESS_COARSE_LOCATION",
            linux: "geoclue",
            web: "geolocation",
        },
    ],
    commands: {
        locate: {
            input: {},
            output: {
                lat: "number",
                lng: "number",
                accuracy: "number|null",
            },
        },
    },
};

// ADR-0100: auto-declarado por import — mount lo negocia optional.
declareModule(locationModuleDef);

/** Resultado de `locate` — discriminado, sin excepciones al caller. */
export type LocateResult =
    | { lat: number; lng: number; accuracy: number | null }
    | "denied"
    | "unavailable"
    | null;

function isHandle(m: ModuleEntry | ModuleHandle): m is ModuleHandle {
    return typeof (m as ModuleHandle).invoke === "function";
}

/**
 * Una lectura de posición. `entry` ausente/sentinel → null; el host
 * responde `permission_denied` si el usuario rechaza el diálogo y
 * `unavailable` si no hay fix conocido (emulador sin fix, GPS off).
 */
export async function locate(
    entry?: ModuleEntry | ModuleHandle | null,
): Promise<LocateResult> {
    // ADR-0099: arg omitido → handle ambient del mount vigente;
    // explícito (tests, multi-mount) gana siempre; null = opt-out.
    if (entry === undefined) entry = resolveModule(LOCATION_MODULE);
    if (!entry || !isHandle(entry)) return null;
    try {
        const r = (await entry.invoke("locate", {})) as {
            lat?: unknown;
            lng?: unknown;
            accuracy?: unknown;
        };
        if (typeof r?.lat !== "number" || typeof r?.lng !== "number") {
            return "unavailable";
        }
        return {
            lat: r.lat,
            lng: r.lng,
            accuracy: typeof r.accuracy === "number" ? r.accuracy : null,
        };
    } catch (e) {
        const code = (e as { code?: unknown })?.code;
        if (code === "permission_denied") return "denied";
        if (code === "unavailable" || code === "module_not_found") return "unavailable";
        return null;
    }
}

/**
 * Petición explícita del permiso `coarse-location` — comando estándar
 * `permission.request` (spec §10.2, ABI v5): el host corre el diálogo
 * del SO (Android) o el flujo del navegador (web). `locate` también lo
 * dispara implícitamente al usarse; este helper existe para UX
 * "pedir al entrar en la pantalla". Entry ausente/sentinel o host sin
 * flujo → false.
 */
export async function requestLocationPermission(
    entry?: ModuleEntry | ModuleHandle | null,
): Promise<boolean> {
    entry = entry ?? resolveModule(LOCATION_MODULE);
    if (!entry || !isHandle(entry)) return false;
    try {
        return await entry.requestPermission("coarse-location");
    } catch {
        return false;
    }
}
