// src/app/state.ts — persistencia de NavState tras muerte de proceso
// (U21, ADR-0075). El host Android retiene el último snapshot emitido
// por JS (módulo nativo "state", comando "save") y lo escribe en
// onSaveInstanceState; al recrear la activity, "getRestore" lo devuelve
// y el mount lo aplica ANTES del push inicial — el back-stack y el
// estado declarado sobreviven a un force-stop en background.
//
// CONTRATO v1 (STATE_SNAPSHOT_VERSION):
//   { v:1, nav: { stack: [{ url, state? }] }, app? }
// — nav.stack: entries del router en orden parent→top; url concreta
//   (match.url, post-redirects); state = entry.stateSnapshot de la app.
// — app: valor libre de services.state.save() — la app lo declara; el
//   mount lo devuelve a services.state.restore() al restaurar.
// — Todo el payload DEBE ser JSON-serializable (cruza callCommand como
//   argsJson). Versionado: v distinta → snapshot ignorado (boot fresco).
// — Alcance v1: stack lineal del shell activo. Stacks detached de tabs
//   no se serializan — restaurar cae al tab activo (ver ADR-0075).

import { NATIVE_ABI_VERSION, type ModuleRuntime, type NativeModuleDef } from "../native/module";
import type { Router } from "../router/router";
import type { AppStateContract } from "./types";

export const STATE_SNAPSHOT_VERSION = 1;

export type NavStackSnapshot = {
    stack: Array<{ url: string; state?: unknown }>;
};

export type StateSnapshot = {
    v: number;
    nav: NavStackSnapshot;
    app?: unknown;
};

/** Manifiesto del módulo host "state" (ADR-0043): save es fire-and-forget. */
export const stateModuleDef: NativeModuleDef = {
    name: "state",
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["state-persistence"],
    // Binding host solo en Android (ElurStateModule) — ADR-0076/0077.
    platforms: ["android"],
    commands: {
        save: { input: { snapshot: "StateSnapshot" }, output: {} },
        getRestore: { input: {}, output: { snapshot: "StateSnapshot|null" } },
    },
};

/** Serializa el stack activo — orden parent→top, url concreta por entry. */
export function snapshotNavStack(router: Router): NavStackSnapshot {
    const stack: Array<{ url: string; state?: unknown }> = [];
    for (const e of router.stack.value) {
        const entry: { url: string; state?: unknown } = { url: e.match.url };
        if (e.stateSnapshot !== undefined) entry.state = e.stateSnapshot;
        stack.push(entry);
    }
    return { stack };
}

export function snapshotState(
    router: Router,
    declared?: AppStateContract,
): StateSnapshot {
    const snap: StateSnapshot = {
        v: STATE_SNAPSHOT_VERSION,
        nav: snapshotNavStack(router),
    };
    if (declared) snap.app = declared.save();
    return snap;
}

/**
 * Reconstruye el stack empujando cada url guardada y re-sembrando su
 * stateSnapshot (saveState escribe en el entry top — se llama tras cada
 * push, antes del siguiente). Tras el último entry siembra restoredState:
 * las pantallas lo leen como si volvieran de un pop (mismo contrato).
 * Un push rechazado por guard detiene la restauración — queda lo montado.
 */
export function restoreNavStack(
    router: Router,
    nav: NavStackSnapshot,
): Promise<boolean> {
    let p: Promise<boolean> = Promise.resolve(true);
    for (const saved of nav.stack) {
        p = p.then((ok) => (ok ? router.push(saved.url) : false)).then((ok) => {
            if (ok && saved.state !== undefined) router.saveState(saved.state);
            return ok;
        });
    }
    return p.then((ok) => {
        if (ok && nav.stack.length > 0) {
            const top = router.stack.value[router.stack.value.length - 1];
            router.restoredState.value = top ? top.stateSnapshot : null;
        }
        return ok;
    });
}

function isSnapshot(v: unknown): v is StateSnapshot {
    const s = v as StateSnapshot | null;
    return (
        !!s &&
        s.v === STATE_SNAPSHOT_VERSION &&
        !!s.nav &&
        Array.isArray(s.nav.stack)
    );
}

/**
 * Consulta al host el snapshot previo (sobrevivió a savedInstanceState).
 * Módulo ausente / versión distinta → null: boot normal, sin carrera —
 * el mount espera esta negociación dentro de `ready`.
 */
export async function loadRestoreSnapshot(
    modules: Pick<ModuleRuntime, "register" | "module">,
): Promise<StateSnapshot | null> {
    try {
        const handle = modules.register(stateModuleDef);
        const r = (await handle.invoke("getRestore")) as { snapshot?: unknown };
        return isSnapshot(r ? r.snapshot : null) ? (r!.snapshot as StateSnapshot) : null;
    } catch {
        return null;
    }
}

/**
 * Empuja el snapshot actual al host (fire-and-forget — el host retiene
 * solo el último). Módulo ausente → rechazo silencioso: la persistencia
 * es capacidad del host, no requisito del runtime.
 */
export function persistSnapshot(
    modules: Pick<ModuleRuntime, "register" | "module">,
    snapshot: StateSnapshot,
): void {
    const handle = modules.module(stateModuleDef.name);
    if (!handle) return;
    void handle.invoke("save", snapshot as unknown as Record<string, unknown>)
        .catch(() => { });
}
