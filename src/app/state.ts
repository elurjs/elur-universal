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
//   argsJson). Versionado (ADR-0151): el reader acepta la ventana
//   [STATE_SNAPSHOT_MIN_VERSION, STATE_SNAPSHOT_VERSION]; fuera de ella
//   el snapshot se descarta CON LOG y se hace cold boot — nunca en
//   silencio. Regla de bumps: campos aditivos NO bumpan v (precedente
//   scroll/focus); un bump marca ruptura y MIN sube a la última versión
//   ilegible + 1. v > CURRENT = snapshot de build más nueva
//   (downgrade) → descarte. El payload `app`/`state` lo versiona la app
//   dentro de su propio envelope — `state.restore()` decide; lo que no
//   se puede perder vive en persisted() (kv sobrevive upgrades).
// — Alcance v1: stack lineal del shell activo. Stacks detached de tabs
//   no se serializan — restaurar cae al tab activo (ver ADR-0075).

import { NATIVE_ABI_VERSION, type ModuleRuntime, type NativeModuleDef } from "../native/module";
import type { Router } from "../router/router";
import type { AppStateContract } from "./types";

export const STATE_SNAPSHOT_VERSION = 1;

/**
 * ADR-0151 — piso de la ventana restaurable: la v más vieja que este
 * runtime aún interpreta. Hoy 1 (= CURRENT): solo se han emitido
 * snapshots v1. Al bump breaking de STATE_SNAPSHOT_VERSION, subir MIN
 * a la última versión cuyo formato ya no se puede leer + 1.
 */
export const STATE_SNAPSHOT_MIN_VERSION = 1;

export type NavStackEntrySnapshot = {
    url: string;
    state?: unknown;
    /** ADR-0148 — id de autoría del scrolleable → y lógica. */
    scroll?: Record<string, number>;
    /** ADR-0149 — id de autoría del último nodo enfocado. */
    focus?: string;
};

export type NavStackSnapshot = {
    stack: Array<NavStackEntrySnapshot>;
    activeTab?: string;
    detachedByTab?: Record<string, Array<NavStackEntrySnapshot>>;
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
    // Binding host: Android (ElurStateModule, savedInstanceState) y
    // Linux (elur_state_module, disco write-through) — ADR-0076/0077.
    platforms: ["android", "linux", "windows"],
    commands: {
        save: { input: { snapshot: "StateSnapshot" }, output: {} },
        getRestore: { input: {}, output: { snapshot: "StateSnapshot|null" } },
    },
};

function serializeEntry(e: Router["stack"]["value"][number]): NavStackEntrySnapshot {
    const entry: NavStackEntrySnapshot = { url: e.match.url };
    if (e.stateSnapshot !== undefined) entry.state = e.stateSnapshot;
    if (e.scrollPositions && Object.keys(e.scrollPositions).length > 0) {
        entry.scroll = { ...e.scrollPositions };
    }
    if (e.focusSlot?.nodeId !== undefined) entry.focus = e.focusSlot.nodeId;
    return entry;
}

/** Serializa el stack activo (y stacks detached de tabs si existen) — orden parent→top. */
export function snapshotNavStack(router: Router): NavStackSnapshot {
    const stack: NavStackSnapshot["stack"] = [];
    for (const e of router.stack.value) {
        stack.push(serializeEntry(e));
    }
    const out: NavStackSnapshot = { stack };
    const detachedMap = typeof router.detachedTabs === "function" ? router.detachedTabs() : undefined;
    if (detachedMap && detachedMap.size > 0) {
        const detachedByTab: Record<string, Array<NavStackEntrySnapshot>> = {};
        for (const [tabId, entries] of detachedMap.entries()) {
            if (entries.length > 0) {
                detachedByTab[tabId] = entries.map(serializeEntry);
            }
        }
        if (Object.keys(detachedByTab).length > 0) {
            out.detachedByTab = detachedByTab;
            if (router.activeTab.value) out.activeTab = router.activeTab.value;
        }
    }
    return out;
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
        if (ok && nav.detachedByTab && typeof router.restoreDetachedTabs === "function") {
            const rebuilt: Record<string, Router["stack"]["value"]> = {};
            for (const [tabId, savedEntries] of Object.entries(nav.detachedByTab)) {
                const tabEntries: Router["stack"]["value"] = [];
                for (let i = 0; i < savedEntries.length; i++) {
                    const s = savedEntries[i];
                    const resolved = router.resolve(s.url);
                    if (resolved) {
                        tabEntries.push({
                            id: `restored-${tabId}-${i}`,
                            match: resolved,
                            ...(s.state !== undefined ? { stateSnapshot: s.state } : {}),
                            ...(s.scroll !== undefined ? { scrollPositions: { ...s.scroll } } : {}),
                            ...(s.focus !== undefined ? { focusSlot: { nodeId: s.focus } } : {}),
                        });
                    }
                }
                if (tabEntries.length > 0) rebuilt[tabId] = tabEntries;
            }
            router.restoreDetachedTabs(rebuilt, nav.activeTab);
        }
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
        typeof s.v === "number" &&
        s.v >= STATE_SNAPSHOT_MIN_VERSION &&
        s.v <= STATE_SNAPSHOT_VERSION &&
        !!s.nav &&
        Array.isArray(s.nav.stack)
    );
}

/** Razón legible del descarte — solo se llama cuando !isSnapshot. */
function snapshotDropReason(snap: unknown): string {
    const sv = (snap as { v?: unknown }).v;
    if (typeof sv !== "number") return "payload sin versión";
    if (sv > STATE_SNAPSHOT_VERSION) {
        return `v${sv} emitida por build más nueva (runtime v${STATE_SNAPSHOT_VERSION})`;
    }
    if (sv < STATE_SNAPSHOT_MIN_VERSION) {
        return `v${sv} bajo el piso restaurable v${STATE_SNAPSHOT_MIN_VERSION}`;
    }
    return "nav.stack ausente o malformado";
}

/**
 * Consulta al host el snapshot previo (sobrevivió a savedInstanceState).
 * Módulo ausente / sin snapshot → null silencioso (boot normal); snapshot
 * presente pero fuera de ventana o malformado → null CON LOG (ADR-0151 —
 * el caso OTA: actualizar la app entre la muerte del proceso y el
 * restore no debe degradar sin rastro). El mount espera esta negociación
 * dentro de `ready`. console.log, no warn: el embed QuickJS no expone
 * console.warn (convención [metrics-js]).
 */
export async function loadRestoreSnapshot(
    modules: Pick<ModuleRuntime, "register" | "module">,
): Promise<StateSnapshot | null> {
    try {
        const handle = modules.register(stateModuleDef);
        const r = (await handle.invoke("getRestore")) as { snapshot?: unknown };
        const snap = r ? r.snapshot : null;
        if (snap === null || snap === undefined) return null;
        if (!isSnapshot(snap)) {
            if (typeof console !== "undefined" && console.log) {
                console.log(
                    `[elur] snapshot de restore descartado (${snapshotDropReason(snap)}) — cold boot`,
                );
            }
            return null;
        }
        return snap;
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
