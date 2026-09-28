// Capa 6 — registry de bindings compositor-elegibles (ADR-0025/0087).
//
// Un estilo es UI-elegible cuando su clave pertenece al subconjunto
// compositor del vocabulario (ADR-0024: no pasa por Yoga — igual que
// CSS transform no afecta layout) Y su valor es {kind:"signal"}.
// El reconciler registra signal→(viewId,key) al montar el binding y
// lo suelta por el mismo canal de trackBinding (destroy del nodo y
// purga de fila reciclada). UIThreadRunner consume el mapa para
// escribir props de View directos desde el contexto UI — el write del
// worklet nunca cruza el hilo JS por tick (aceptación R6.2).

export const UI_STYLE_KEYS = new Set([
    "opacity", "translateX", "translateY", "scaleX", "scaleY", "rotate",
]);

export function isUiStyleKey(key: string): boolean {
    return UI_STYLE_KEYS.has(key);
}

/**
 * Registry en globalThis: reconciler y runner pueden venir de bundles
 * distintos (elurReconciler.js / elurAnimations.js en paridad, o un
 * host que componga por módulos) — cada bundle empaqueta su propia
 * instancia del módulo y un Map privado partiría el contrato.
 * La clave global sigue la convención __elur_* del runtime.
 *   signal (nombre registry) → viewId → claves de estilo ligadas.
 */
type UiRegistry = Map<string, Map<number, Set<string>>>;
const registry: UiRegistry = (() => {
    const g = globalThis as { __elurUiBinds?: UiRegistry };
    if (!g.__elurUiBinds) g.__elurUiBinds = new Map();
    return g.__elurUiBinds;
})();

export function uiBindAdd(signal: string, nodeId: number, key: string): void {
    let m = registry.get(signal);
    if (!m) registry.set(signal, (m = new Map()));
    let ks = m.get(nodeId);
    if (!ks) m.set(nodeId, (ks = new Set()));
    ks.add(key);
}

export function uiBindDrop(signal: string, nodeId: number, key: string): void {
    const m = registry.get(signal);
    const ks = m?.get(nodeId);
    if (!m || !ks) return;
    ks.delete(key);
    if (ks.size === 0) m.delete(nodeId);
    if (m.size === 0) registry.delete(signal);
}

/** Nodo destruido/cerrado — purga todas sus entradas de cualquier signal. */
export function uiBindDropNode(nodeId: number): void {
    for (const [sig, m] of registry) {
        if (m.delete(nodeId) && m.size === 0) registry.delete(sig);
    }
}

/**
 * Recolecta bindings para un set de signals — forma serializable que
 * viaja en el spec del UI worklet:
 *   { signalName: [[viewId, styleKey], …] }
 */
export function uiBindCollect(
    names: string[],
): Record<string, Array<[number, string]>> {
    const out: Record<string, Array<[number, string]>> = {};
    for (const name of names) {
        const m = registry.get(name);
        if (!m) continue;
        const arr: Array<[number, string]> = [];
        for (const [id, keys] of m) for (const k of keys) arr.push([id, k]);
        if (arr.length > 0) out[name] = arr;
    }
    return out;
}

/** Tests/diagnóstico. */
export function uiBindSize(): number {
    let n = 0;
    for (const m of registry.values()) for (const ks of m.values()) n += ks.size;
    return n;
}
