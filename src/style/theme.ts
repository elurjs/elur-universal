// ADR-0132 — tema declarativo: modos nombrados con tokens que son
// signals, `initial:"system"` siguiendo el esquema del SO y `persist`
// sobre el módulo kv ambient (sin ciclo src→packages: se habla el ABI
// público del módulo — objeto "store", métodos get/set — vía whenModule).
//
// DOM-free: la fuente del esquema del sistema la alimenta el backend
// (web: matchMedia prefers-color-scheme en createWebApplier; Android:
// ElurBridge.colorScheme() al montar + evento "__elur_scheme" en
// onConfigurationChanged, uiMode en configChanges). SSR arranca en
// "light"; el handler puede fijar otro valor con setSystemColorScheme
// antes del render para que servidor y cliente coincidan.
//
//   const theme = createTheme({
//       modes: { day: { ink: "#0A2A3B", paper: "#EEF5F6" },
//                night: { ink: "#D8EAF0", paper: "#07161F" } },
//       initial: "system",
//       system: { light: "day", dark: "night" },
//       persist: "app.theme",
//   });
//   theme.mode        → Signal resuelto ("day"|"night"), readonly
//   theme.choice      → Signal<"day"|"night"|"system"> (set escribe aquí)
//   theme.tokens.ink  → ReadonlySignal — usable directo en style/ui``

import { computed, effect, signal } from "@elurjs/core/signals";
import type { Signal } from "@elurjs/core/signals";
import { whenModule } from "../native/module";
import type { ModuleEntry, ModuleHandle } from "../native/module";

function isHandle(m: ModuleEntry): m is ModuleHandle {
    return typeof (m as ModuleHandle).invoke === "function";
}

export type ColorScheme = "light" | "dark";

const scheme = signal<ColorScheme>("light");

/** Esquema del SO — readonly para la app; la escribe el backend. */
export const systemColorScheme: { readonly value: ColorScheme } = scheme;

/** Punto de escritura del backend (web matchMedia, Android uiMode)
 *  y override de tests/SSR. */
export function setSystemColorScheme(v: ColorScheme): void {
    if (v === "light" || v === "dark") scheme.value = v;
}

// ADR-0141 — cookie de esquema para SSR sin destello: el backend con DOM
// (web) registra escritor y lector; el DOM-free solo declara los puntos.
// El valor escrito es el esquema RESUELTO ("light"|"dark"), no el modo —
// el handler SSR solo necesita alimentar systemColorScheme.
let themeCookieSink: ((name: string, scheme: ColorScheme | null) => void) | null = null;
let themeCookieSource: ((name: string) => ColorScheme | null) | null = null;

/** Registra el escritor de cookies del host (web: document.cookie). */
export function setThemeCookieSink(
    fn: ((name: string, scheme: ColorScheme | null) => void) | null,
): void {
    themeCookieSink = fn;
}

/** Registra el lector de cookies del host — siembra `initial` antes de
 *  que kv resuelva la elección persistida (hidratación sin flash). */
export function setThemeCookieSource(
    fn: ((name: string) => ColorScheme | null) | null,
): void {
    themeCookieSource = fn;
}

export interface ThemeSpec<M extends string> {
    /** Tokens por modo — mismas claves en todos (se verifica al crear). */
    modes: Record<M, Record<string, string | number>>;
    /** Modo inicial o "system" (sigue a systemColorScheme vía `system`).
     *  NoInfer: `M` se infiere solo de `modes`. */
    initial?: NoInfer<M> | "system";
    /** Modo que aplica "system" por esquema — obligatorio con
     *  initial:"system". */
    system?: { light: NoInfer<M>; dark: NoInfer<M> };
    /** Clave kv ambient para persistir `choice` (nada en SSR). */
    persist?: string;
    /** Nombre de cookie con el esquema resuelto para SSR (ADR-0141):
     *  elección explícita → "light"|"dark" vía el mapa `system`;
     *  "system" → borra la cookie (el servidor sigue Sec-CH). Requiere
     *  `system` — un modo fuera del mapa no es expresable como esquema
     *  y no escribe nada. */
    cookie?: string;
}

export interface Theme<M extends string> {
    /** Elección del usuario ("system" incluido) — `set` escribe aquí. */
    readonly choice: Signal<M | "system">;
    /** Modo efectivo — resuelto tras aplicar `system` si corresponde. */
    readonly mode: { readonly value: M };
    /** Un signal por token — lee el modo efectivo. */
    readonly tokens: {
        readonly [K in keyof ThemeSpec<M>["modes"][M]]:
        Signal<ThemeSpec<M>["modes"][M][K]>;
    };
    set(choice: M | "system"): void;
}

export function createTheme<M extends string>(spec: ThemeSpec<M>): Theme<M> {
    const names = Object.keys(spec.modes) as M[];
    if (names.length === 0) throw new Error("[elur] createTheme: `modes` vacío");
    const first = names[0];
    if (spec.initial === "system" && !spec.system) {
        throw new Error("[elur] createTheme: initial:'system' requiere `system` {light,dark}");
    }
    // ADR-0141: la cookie siembra `initial` con el modo que el SSR ya
    // pintó — kv sigue siendo la fuente autoritativa cuando resuelve.
    let initial = spec.initial ?? first;
    if (spec.cookie && spec.system) {
        const sc = themeCookieSource?.(spec.cookie);
        if (sc === "dark") initial = spec.system.dark;
        else if (sc === "light") initial = spec.system.light;
    }
    const choice = signal<M | "system">(initial);
    const mode = computed<M>(() => {
        const c = choice.value;
        if (c !== "system") return c;
        const map = spec.system!;
        return systemColorScheme.value === "dark" ? map.dark : map.light;
    });
    // Un computed por token — `tokens.ink` es un signal usable tal cual.
    type Tokens = ThemeSpec<M>["modes"][M];
    const tokens = {} as { [K in keyof Tokens]: Signal<Tokens[K]> };
    const base = spec.modes[first];
    for (const k of Object.keys(base)) {
        const key = k as keyof Tokens;
        tokens[key] = computed(() => spec.modes[mode.value][key]) as Signal<Tokens[keyof Tokens]>;
    }

    if (spec.cookie) {
        const name = spec.cookie;
        // choice→esquema por el mapa system; "system" borra la cookie
        // (SSR sigue el client hint); modo fuera del mapa no escribe.
        effect(() => {
            const c = choice.value;
            if (c === "system") {
                themeCookieSink?.(name, null);
                return;
            }
            const sys = spec.system;
            const sc: ColorScheme | null = !sys ? null
                : c === sys.dark ? "dark"
                    : c === sys.light ? "light"
                        : null;
            if (sc) themeCookieSink?.(name, sc);
        });
    }

    if (spec.persist) {
        const key = spec.persist;
        // ABI del módulo kv (objeto "store", métodos get/set) — sin
        // importar @elurjs/kv para no crear un ciclo de paquetes.
        void whenModule("kv").then(async (entry) => {
            if (!isHandle(entry)) return;
            try {
                const store = await entry.createObject("store");
                const r = await store.invoke("get", { key }) as { value?: unknown };
                const v = typeof r?.value === "string" ? JSON.parse(r.value) : undefined;
                if (v === "system" || (typeof v === "string" && v in spec.modes)) {
                    choice.value = v;
                }
                effect(() => {
                    void store.invoke("set", {
                        key, value: JSON.stringify(choice.value),
                    }).catch(() => { });
                });
            } catch { /* kv no disponible o corrupto — sin persistencia */ }
        });
    }

    return {
        choice,
        mode,
        tokens,
        set: (c) => { choice.value = c; },
    };
}
