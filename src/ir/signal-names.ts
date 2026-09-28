// Capa 0 — mapa global Signal → nombre de registry (ADR-0025).
// ui`` nombra signals por template (`s0`, `s1`…); los consumidores que
// serializan referencias a signals (WorkletSpec.capture) necesitan el
// nombre canónico para correlacionar con los bindings del documento.
// WeakMap: la entrada muere con el Signal — sin leaks entre pantallas.

import type { Signal } from "@elurjs/core/signals";

// Registry en globalThis: el escritor (regSignal de ui`` — bundle
// elurUi) y el lector (uiRunner — bundle elurAnimations) pueden venir
// de módulos empaquetados por separado; un WeakMap privado por módulo
// partiría la correlación nombre↔signal entre bundles.
const names: WeakMap<Signal<unknown>, string> = (() => {
    const g = globalThis as { __elurSignalNames?: WeakMap<Signal<unknown>, string> };
    if (!g.__elurSignalNames) g.__elurSignalNames = new WeakMap();
    return g.__elurSignalNames;
})();

/** Registra el nombre canónico de un Signal (llamado por regSignal de ui``). */
export function registerSignalName(sig: Signal<unknown>, name: string): void {
    if (!names.has(sig)) names.set(sig, name);
}

/** Nombre de registry del Signal, o undefined si nunca pasó por ui``. */
export function signalNameOf(sig: Signal<unknown>): string | undefined {
    return names.get(sig);
}
