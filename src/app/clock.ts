// ADR-0134 — `clock(ms)`: "la hora actual" como signal. DOM-free.
//
// Tickea solo mientras tiene suscriptores (los lectores dentro de
// effects/computed quedan en `_subs` del signal interno en la misma
// lectura — el intervalo se arma en el primer read suscrito y se
// desarma solo cuando la lista queda vacía). En el host embebido el
// propio timer lo arma ElurBridge.setTimer → pausado en `suspended`
// y cancelado en `close` por la sesión; en SSR (sin setInterval) es
// estático. Usar en texto/estilos con `${() => t.value}`.
//
//   const now = clock(30_000);

import { signal } from "@elurjs/core/signals";
import type { Signal } from "@elurjs/core/signals";

interface Subscribable { _subs?: Set<unknown> }

export function clock(intervalMs = 30_000): Signal<number> {
    const inner = signal(Date.now());
    const subs = inner as unknown as Subscribable;
    let timer: ReturnType<typeof setInterval> | null = null;

    const arm = () => {
        if (timer !== null || typeof setInterval !== "function") return;
        timer = setInterval(() => {
            // Sin suscriptores: desarmar — la próxima lectura suscrita
            // re-arma. (Lecturas fuera de effect no registran sub.)
            if (subs._subs && subs._subs.size === 0) {
                clearInterval(timer!);
                timer = null;
                return;
            }
            inner.value = Date.now();
        }, Math.max(1, intervalMs | 0));
    };

    return {
        get value() {
            const v = inner.value;   // registra el sub del effect activo
            arm();
            return v;
        },
        set value(_v: number) { /* readonly: la hora la fija el reloj */ },
        peek: () => inner.peek(),
        update: () => { },
    } as unknown as Signal<number>;
}
