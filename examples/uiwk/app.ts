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

// scrollFx: el offset del RecyclerView conduce el translateY de la
// franja parallax — directo desde el contexto UI, sin despertar el
// JsThread. La franja es un target dedicado: la caja azul pertenece
// solo al worklet `drive`.
const parallax = worklet(
    (y: number) => {
        headerY.value = -y * 0.35;
    },
    { signals: { headerY } },
);

// dragFx: el canal táctil nativo conduce el translate de la caja verde
// — sigue al dedo desde el contexto UI, sin despertar el JsThread.
// El canal entrega delta crudo POR GESTO (dx/dy lógicas desde el down;
// phase 1=down, 2=move, 0=up — ADR-0087 §gestures): componer sobre el
// translate vigente es decisión del worklet. dragOX/dragOY son signals
// declaradas sin binds — scratch persistente entre evals (patrón
// shared-value): en phase=1 anclan el translate actual para que el
// gesto no teleporte la caja a su posición de layout.
const dragX = signal(0);
const dragY = signal(0);
const dragOX = signal(0);
const dragOY = signal(0);
const drag = worklet(
    (dx: number, dy: number, p: number) => {
        if (p === 1) {
            dragOX.value = dragX.value;
            dragOY.value = dragY.value;
            return;
        }
        dragX.value = dragOX.value + dx;
        dragY.value = dragOY.value + dy;
    },
    { signals: { dragX, dragY, dragOX, dragOY } },
);

const items = signal(
    Array.from({ length: 120 }, (_, i) => ({ k: `r${i}`, t: `Fila ${i}` })),
);

// rowFx: evaluado síncrono dentro del onBindViewHolder nativo — la fila
// nace transformada (indentación zebra por posición) sin despertar el
// JsThread ni esperar frame. `row` es el proxy compositor del itemView.
const rowFx = worklet(
    (pos: number, row: { translateX: number }) => {
        row.translateX = (pos % 2) * 10;
    },
    {},
);

// CESM↔UI (ADR-0087 §cesm): el scroll del scroll-view auxiliar escribe
// la región workletSafe "ev:<h>:scroll:scroll:<node>" por seqlock — el
// worklet la lee directa en el contexto UI (scr.read(0) = y lógico) y
// funde la opacidad de la insignia. Nada cruza al JsThread por frame.
const cesmFade = signal(1);
const cesmInfo = signal("—");
let cesmRegion = "";
let cesmStarted = false;
let scrollHandlerName = "";

const cesmWk = (region: string) => worklet(
    (_t: number, R?: { scr: { get(i: number): number } }) => {
        const y = R ? R.scr.get(0) : 0;
        cesmFade.value = y > 300 ? 0 : 1 - y / 300;
    },
    { signals: { cesmFade }, cesm: { scr: region } },
);

const onDemoScroll = (e?: unknown) => {
    if (cesmStarted) return;
    // El handler recibe el envelope ADR-0047 {v,event,origin,ts,data} —
    // `node` viaja dentro de data (extraJson del attach).
    const node = (e as { data?: { node?: number } } | undefined)?.data?.node;
    if (typeof node !== "number" || !scrollHandlerName) return;
    cesmStarted = true;
    cesmRegion = `ev:${scrollHandlerName}:scroll:scroll:${node}`;
    cesmInfo.value = cesmRegion;
    animate(cesmWk(cesmRegion), { duration: 16, iterations: -1 })?.finished.then(
        () => { }, () => { });
};

const rowT = {
    type: "row" as const,
    style: {
        alignItems: "center",
        paddingLeft: 14,
        paddingRight: 14,
        backgroundColor: 0xffffffff,
    },
    children: [
        {
            type: "text" as const,
            text: { binding: { kind: "signal" as const, signal: "t" }, initial: "" },
            style: { fontSize: 15, color: 0xff22394e },
        },
    ],
};

// El RecyclerView nativo ES el scroller (ADR-0087 §bind): anidarlo en
// un scroll-view del árbol duplica el scrolling y deforma la lista.
// flexGrow en el propio nodo lista le da el espacio restante.
const list = repeat({
    items, key: (it) => it.k,
    template: rowT,
    materialization: "host",
    virtual: { rowHeight: 44 },
    scrollFx: parallax,
    rowFx,
});
list.style = { flexGrow: 1 };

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

// Botón de conflicto compositor (ADR-0087 §conflicts): lanza un segundo
// worklet sobre `x` SIN cancelar el vivo — dos UI-worklets reclaman el
// mismo (viewId,translateX) → el runner debe emitir el warn determinista.
const startConflict = () => {
    animate(drive, { duration: 1200, iterations: -1 })?.finished.then(
        () => { }, () => { });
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
        <column style=${{ gap: 6, padding: 12, flex: 1 }}>
            <text style=${{ fontSize: 18 }}>UIThreadRunner R6.2 + scroll</text>
            <text>x=${computed(() => Math.round(x.value * 10) / 10)}</text>
            <text>ticks=${ticks}</text>
            <text>status=${status}</text>
            <row style=${{
            width: 60, height: 60,
            backgroundColor: 0xff3366cc,
            translateX: x,
        }}/>
            <row style=${{
            width: 60, height: 60,
            backgroundColor: 0xff22aa66,
            translateX: dragX,
            translateY: dragY,
        }} dragFx=${drag}/>
            <row style=${{ gap: 8 }}>
                <button @press=${startAnim} style=${{ height: 40, fontSize: 13 }}><text>Animar azul</text></button>
                <button @press=${startSpring} style=${{ height: 40, fontSize: 13 }}><text>Spring azul</text></button>
                <button @press=${stopAnim} style=${{ height: 40, fontSize: 13 }}><text>Parar</text></button>
            </row>
            <row style=${{ gap: 8 }}>
                <button @press=${blockJs} style=${{ height: 40, fontSize: 13 }}><text>Bloquear JS 3s</text></button>
                <button @press=${startConflict} style=${{ height: 40, fontSize: 13 }}><text>Conflicto (logcat)</text></button>
            </row>
            <text style=${{ fontSize: 11, color: 0xff556677 }}>Bloquear JS congela "ticks" (JsThread) — los worklets siguen. Conflicto lanza un 2º worklet sobre x sin cancelar → warn en logcat.</text>
            <text>cesm=${cesmInfo}</text>
            <row style=${{
            width: 120, height: 22,
            backgroundColor: 0xffff8800,
            opacity: cesmFade,
        }}/>
            <scroll-view style=${{ height: 60 }} @scroll=${onDemoScroll}>
                <column style=${{ gap: 4 }}>
                    <text>aux-scroll: su región CESM alimenta el fade naranja</text>
                    <text>contenido largo para scrollear ···················</text>
                    <text>⋯ scrollea aquí → la barra naranja se funde ⋯</text>
                    <text>contenido largo para scrollear ···················</text>
                    <text>fin del aux-scroll</text>
                </column>
            </scroll-view>
            <row style=${{
            height: 26,
            backgroundColor: 0xff7744cc,
            translateY: headerY,
        }}/>
            ${list}
        </column>
    `;
    // El nombre del handler scroll (h<N>) se recupera por identidad —
    // el nombre de la región CESM `ev:<h>:scroll:scroll:<node>` lo
    // compone el host con ese id + el nodeId que llega en el evento.
    scrollHandlerName =
        Object.keys(doc.handlers).find((k) => doc.handlers[k] === onDemoScroll) ?? "";
    return {
        document: doc.document,
        signals: doc.signals,
        handlers: doc.handlers,
        keyFns: doc.keyFns,
        factories: doc.factories,
    };
}
