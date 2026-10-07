// src/app/state.ts — persistencia de NavState tras muerte de proceso
// (U21, ADR-0075). El host Android retiene el último snapshot emitido
// por JS (módulo nativo "state", comando "save") y lo escribe en
// onSaveInstanceState; al recrear la activity, "getRestore" lo devuelve
// y el mount lo aplica ANTES del push inicial — el back-stack y el
// estado declarado sobreviven a un force-stop en background.
//
// CONTRATO v1 (STATE_SNAPSHOT_VERSION):
//   { v:1, nav: { stack: [{ url, state?, scroll? }] }, app? }
// — nav.stack: entries del router en orden parent→top; url concreta
//   (match.url, post-redirects); state = entry.stateSnapshot de la app.
// — scroll (ADR-0148, aditivo): {idDeAutoría → y lógica} de los
//   scrolleables nombrados de la pantalla. Ausente en snapshots
//   antiguos — los readers toleran el campo en ambos sentidos, por eso
//   no bumpa STATE_SNAPSHOT_VERSION.
// — focus (ADR-0149, aditivo): id de autoría del último nodo enfocado
//   de la pantalla — el remount re-aplica `focused` sobre ese nodo.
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
    stack: Array<{
        url: string;
        state?: unknown;
        /** ADR-0148 — id de autoría del scrolleable → y lógica. */
        scroll?: Record<string, number>;
        /** ADR-0149 — id de autoría del último nodo enfocado. */
        focus?: string;
    }>;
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
    const stack: NavStackSnapshot["stack"] = [];
    for (const e of router.stack.value) {
        const entry: NavStackSnapshot["stack"][number] = { url: e.match.url };
        if (e.stateSnapshot !== undefined) entry.state = e.stateSnapshot;
        // ADR-0148: copia — el mapa vivo del entry sigue mutando con el
        // scroll del usuario; el snapshot debe quedar congelado.
        if (e.scrollPositions && Object.keys(e.scrollPositions).length > 0) {
            entry.scroll = { ...e.scrollPositions };
        }
        // ADR-0149: el foco recordado viaja como string (el id de
        // autoría es la única clave que sobrevive al remount).
        if (e.focusSlot?.nodeId !== undefined) entry.focus = e.focusSlot.nodeId;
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
            // ADR-0148: el mapa restaurado es también el sink vivo — la
            // pantalla remontada lee su posición y sigue escribiendo.
            if (ok && saved.scroll !== undefined) {
                const top = router.stack.value[router.stack.value.length - 1];
                if (top) top.scrollPositions = { ...saved.scroll };
            }
            // ADR-0149: misma mecánica para el foco recordado.
            if (ok && saved.focus !== undefined) {
                const top = router.stack.value[router.stack.value.length - 1];
                if (top) top.focusSlot = { nodeId: saved.focus };
            }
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
