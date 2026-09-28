// App de validación R6.2 — UIThreadRunner en dispositivo.
// Una caja ligada a `x` por la clave compositor translateX (whitelist
// ADR-0024/0087: no pasa por Yoga). El worklet `drive` la anima por
// el segundo contexto del hilo UI; el botón BLOQUEAR ejecuta un
// busy-wait de 3s en el hilo JS — si el runner vive en UI, la caja
// sigue moviéndose mientras `ticks` se congela (prueba de aceptación).

import { signal, computed } from "@elurjs/core/signals";
import { ui, repeat } from "../../src/ir/ui";
import { worklet, animate, withSpring, type AnimationHandle } from "../../src/animations/index";

const x = signal(0);
const headerY = signal(0);
const ticks = signal(0);
const status = signal("idle");

// scrollFx: el offset del RecyclerView conduce el translateY del header
// — parallax directo desde el contexto UI, sin despertar el JsThread.
const parallax = worklet(
    (y: number) => {
        headerY.value = -y * 0.35;
    },
    { signals: { headerY } },
);

const items = signal(
    Array.from({ length: 120 }, (_, i) => ({ k: `r${i}`, t: `Fila ${i}` })),
);

const rowT = {
    type: "row" as const,
    style: { padding: 12, backgroundColor: 0xffeef3f8 },
    children: [{ type: "text" as const, text: { binding: { kind: "signal" as const, signal: "t" }, initial: "" } }],
};

const drive = worklet(
    (t: number) => {
        x.value = 200 * t;
    },
    { signals: { x } },
);

let handle: AnimationHandle | undefined;
// Heartbeat del JsThread (embebido no tiene setInterval): un worklet
// sin binds compositor corre en el MainThreadRunner por frame — se
// congela durante el busy-wait, que es lo que `ticks` evidencia.
const heartbeat = worklet(() => { ticks.value++; }, { signals: { ticks } });
let heartbeatStarted = false;

const startAnim = () => {
    handle?.cancel();
    status.value = "running";
    const h = animate(drive, {
        duration: 1500,
        iterations: -1,
        direction: "alternate",
        easing: "linear",
    });
    handle = h;
    // Guard por identidad: el "cancelled" del handle viejo llega async
    // (tombstone) y no debe pisar el estado del handle nuevo.
    h?.finished.then(
        () => { if (handle === h) status.value = "done"; },
        () => { if (handle === h) status.value = "cancelled"; },
    );
    if (!heartbeatStarted) {
        heartbeatStarted = true;
        animate(heartbeat, { duration: 16, iterations: -1 })?.finished.then(
            () => { }, () => { });
    }
};

const blockJs = () => {
    status.value = "blocking JS 3s…";
    console.log("[uiwk-app] busy start");
    const t0 = Date.now();
    while (Date.now() - t0 < 3000) { /* busy-wait deliberado */ }
    console.log("[uiwk-app] busy end");
    status.value = "unblocked";
};

const stopAnim = () => {
    handle?.cancel();
    handle = undefined;
};

const startSpring = () => {
    handle?.cancel();
    status.value = "spring";
    handle = withSpring(x, 200, { stiffness: 90, damping: 11 });
    handle?.finished.then(
        () => { status.value = "spring settled"; },
        () => { status.value = "spring cancelled"; },
    );
};

export function createUiwkApp() {
    const doc = ui`
        <column style=${{ gap: 10, padding: 16, flex: 1 }}>
            <text style=${{ fontSize: 18 }}>UIThreadRunner R6.2 + scroll</text>
            <text>x=${computed(() => Math.round(x.value * 10) / 10)}</text>
            <text>ticks=${ticks}</text>
            <text>status=${status}</text>
            <row style=${{
            width: 60, height: 60,
            backgroundColor: 0xff3366cc,
            translateX: x,
            translateY: headerY,
        }}/>
            <row style=${{ gap: 8 }}>
                <button @press=${startAnim}><text>Animar</text></button>
                <button @press=${blockJs}><text>Bloquear JS</text></button>
                <button @press=${startSpring}><text>Spring</text></button>
                <button @press=${stopAnim}><text>Cancelar</text></button>
            </row>
            <scroll-view style=${{ flexGrow: 1 }}>
                ${repeat({
            items, key: (it) => it.k,
            template: rowT,
            materialization: "host",
            virtual: { rowHeight: 44 },
            scrollFx: parallax,
        })}
            </scroll-view>
        </column>
    `;
    return {
        document: doc.document,
        signals: doc.signals,
        handlers: doc.handlers,
        keyFns: doc.keyFns,
        factories: doc.factories,
    };
}
