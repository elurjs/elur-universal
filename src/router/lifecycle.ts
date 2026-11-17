/**
 * Ciclo de vida de pantallas (`onMount`, `onEnter`, `onLeave`) y estado
 * global de la aplicación (`appState: Signal<"active" | "background">`).
 *
 * DOM-free: corre en V8, QuickJS-ng y Hermes.
 *
 * - `onMount(fn)`: corre al montar la pantalla en el shell; si retorna una
 *   función de limpieza, se ejecuta cuando la pantalla se destruye (`pop`
 *   o `replace`).
 * - `onEnter(fn)`: corre cada vez que la pantalla pasa a ser la ruta activa
 *   visible (montaje inicial, retorno por `back` o cambio de pestaña `tab`);
 *   si retorna una función de limpieza, se ejecuta automáticamente al salir.
 * - `onLeave(fn)`: corre cada vez que la pantalla pierde visibilidad (cuando
 *   otra ruta hace `push` encima, cambia el `tab` activo o se destruye).
 * - `appState`: señal reactiva `"active" | "background"` alimentada por
 *   `__elur_suspend` / `__elur_resume` (ADR-0048) en nativo y
 *   `visibilitychange` en Web.
 */

import { onCleanup, signal, type Signal } from "@elurjs/core/signals";

export type AppLifecycleState = "active" | "background";

export type ScreenLifecycleHook = () => unknown;

export interface ScreenLifecycleCollector {
    readonly mountHooks: ScreenLifecycleHook[];
    readonly enterHooks: ScreenLifecycleHook[];
    readonly leaveHooks: Array<() => void>;
}

let currentCollector: ScreenLifecycleCollector | null = null;

/** Crea un colector de hooks para una instancia de pantalla en `ScreenHost`. */
export function createLifecycleCollector(): ScreenLifecycleCollector {
    return {
        mountHooks: [],
        enterHooks: [],
        leaveHooks: [],
    };
}

/** Ejecuta `fn` recolectando `onMount`/`onEnter`/`onLeave` en `collector`. */
export function runWithLifecycleCollector<T>(
    collector: ScreenLifecycleCollector,
    fn: () => T,
): T {
    const prev = currentCollector;
    currentCollector = collector;
    try {
        return fn();
    } finally {
        currentCollector = prev;
    }
}

/**
 * Registra un callback que corre una sola vez cuando la pantalla se monta.
 * Si devuelve un cleanup `() => void`, este corre cuando la pantalla sale
 * definitivamente de la pila (`destroy`).
 */
export function onMount(fn: ScreenLifecycleHook): void {
    if (currentCollector) {
        currentCollector.mountHooks.push(fn);
        return;
    }
    const clean = fn();
    if (typeof clean === "function") {
        onCleanup(clean as () => void);
    }
}

/**
 * Registra un callback que corre cada vez que la pantalla entra como vista
 * activa (mount inicial, retorno tras `back`, o activación de `tab`).
 * Si devuelve un cleanup `() => void`, este se ejecuta al salir (`onLeave`).
 */
export function onEnter(fn: ScreenLifecycleHook): void {
    if (currentCollector) {
        currentCollector.enterHooks.push(fn);
        return;
    }
    const clean = fn();
    if (typeof clean === "function") {
        onCleanup(clean as () => void);
    }
}

/**
 * Registra un callback que corre cada vez que la pantalla deja de ser la
 * vista activa (otro `push` encima, cambio de `tab` o `destroy`).
 */
export function onLeave(fn: () => void): void {
    if (currentCollector) {
        currentCollector.leaveHooks.push(fn);
        return;
    }
    onCleanup(fn);
}

/** Estado reactivo de primer plano / fondo de la aplicación (ADR-0048). */
export const appState: Signal<AppLifecycleState> = signal<AppLifecycleState>("active");

const focusListeners = new Set<() => void>();

/** Actualiza `appState` y notifica listeners al volver a `"active"`. */
export function setAppState(next: AppLifecycleState): void {
    const prev = appState.value;
    if (prev === next) return;
    appState.value = next;
    if (next === "active") {
        for (const cb of [...focusListeners]) {
            try { cb(); } catch { /* listener de usuario */ }
        }
    }
}

/**
 * Suscribe un callback (p.ej. revalidación de `@elurjs/query`) que se
 * dispara cuando la pantalla actual gana foco (`onEnter`) o cuando la
 * aplicación vuelve de `"background"` a `"active"`.
 */
export function onScreenOrAppFocus(cb: () => void): () => void {
    focusListeners.add(cb);
    const unsubApp = () => { focusListeners.delete(cb); };
    if (currentCollector) {
        currentCollector.enterHooks.push(() => {
            cb();
        });
    }
    onCleanup(unsubApp);
    return unsubApp;
}
