// Elur Stress Feed — app de estrés REAL compartida (web + Android).
// Mismo source en ambos targets: feed virtualizado con imágenes de red,
// updates en vivo por signal, un worklet por frame (rAF en web /
// Choreographer en Android) y nav a detalle con springs.
//
// El payload de scroll difiere por plataforma: Android lo reporta como
// handler global "onScroll" (string en px físicos + "onDensity" una vez);
// web llega por @scroll DOM (Event → scrollTop, ya en px lógicos).
// Ambos se normalizan a unidades lógicas (dp) antes de virtualizar.

import { signal, computed, batch } from "@elurjs/core/signals";
import type { Signal } from "@elurjs/core/signals";
import { ui, repeat } from "../../src/ir/ui";
import { createRouter, defineRoutes, defineShells } from "../../src/router";
import type { ScreenCtx } from "../../src/router/screen-host";
import { worklet, animate, withSpring, getWorkletRunner } from "../../src/animations/index";

const now = () => Date.now();
const log = (m: string) => console.log(`[feed] ${m}`);

// ── Modelo ────────────────────────────────────────────────────────────

const ROW_H = 72; // unidades lógicas por fila (dp Android / px web)
const BUFFER = 12; // filas extra arriba/abajo del viewport

type Item = {
    id: number;
    title: string;
    seed: number;
    likes: Signal<number>;
    on: Signal<boolean>;
};

function makeItem(id: number): Item {
    return {
        id,
        title: `Publicación #${id} — ${["foto", "video", "post", "noticia"][id % 4]}`,
        seed: (id * 7919) % 1000,
        likes: signal((id * 37) % 500),
        on: signal(id % 5 === 0),
    };
}

const items = signal<Item[]>(Array.from({ length: 600 }, (_, i) => makeItem(i)));

// ── Scroll → virtualización (ADR-0033/0047) ───────────────────────────
// El evento "scroll" llega como EventEnvelope — ev.data = {y, vh} en
// unidades lógicas, idéntico en web y Android. La ventana la calcula el
// reconciler — la app solo alimenta scrollFeed y lo reusa para stats.

const scrollFeed = signal({ y: 0, vh: 0, ty: undefined as number | undefined });
const scrollEv = signal(0);
const onScrollNode = (e?: unknown) => {
    const d = (e as { data?: { y?: number; vh?: number; ty?: number } } | undefined)?.data;
    scrollFeed.value = { y: d?.y ?? 0, vh: d?.vh ?? 0, ty: d?.ty };
    scrollEv.value++;
};

// Registry compartido — entry.ts lo usa como `app.handlers` (Android
// dispatch global + merge de handlers de pantalla).
const handlers: Record<string, (e?: unknown) => void> = {};

const VP_DP = 900; // fallback hasta el primer reporte de viewport
const visible = computed(() => {
    const { y, vh } = scrollFeed.value;
    const vp = vh > 0 ? vh : VP_DP;
    const start = Math.max(0, Math.floor(y / ROW_H) - BUFFER);
    const end = Math.min(
        items.value.length,
        Math.ceil((y + vp) / ROW_H) + BUFFER,
    );
    return { start, end, slice: items.value.slice(start, end) };
});

// ── Vida en vivo + fps ────────────────────────────────────────────────
// Un worklet corre por frame (rAF web / Choreographer Android): escribe
// el ancho de la barra (update-style de layout cada frame) y cada ~15
// frames toca likes de items visibles (update-text real bajo scroll).

const barW = signal(24);
const fps = signal(0);
const updates = signal(0);
const liveOn = signal(true);

let f = 0;
let fT0 = now();
const pump = worklet(
    () => {
        f++;
        barW.value = 18 + 30 * Math.abs(Math.sin(f * 0.04));
        if (f % 20 === 0) {
            fps.value = Math.round((f * 1000) / Math.max(1, now() - fT0));
        }
        if (liveOn.value && f % 15 === 0) {
            const { start, end, slice } = visible.value;
            for (let k = 0; k < 3; k++) {
                const it = slice[Math.floor(Math.random() * Math.max(1, end - start))];
                if (it) it.likes.value++;
            }
            updates.value += 3;
        }
    },
    { signals: {} },
);
// animate() se dispara en el primer mount de feedScreen: el runner lo
// instala el composition root (createEmbeddedHost / rAF lazy en web) y
// este módulo evalúa antes — a nivel de módulo sería no-op permanente.
let pumpStarted = false;

// ── Controles ─────────────────────────────────────────────────────────

const burst = () => {
    batch(() => {
        for (const it of items.value.slice(0, 300)) it.likes.value++;
    });
    updates.value += 300;
};
const add500 = () => {
    const base = items.value.length;
    items.value = items.value.concat(
        Array.from({ length: 500 }, (_, i) => makeItem(base + i)),
    );
};
const toggleLive = () => {
    liveOn.value = !liveOn.value;
};

// ── Router + screens ──────────────────────────────────────────────────

const statsLine = () =>
    computed(
        () =>
            `fps ${fps.value} · vis ${visible.value.start}-${visible.value.end} ` +
            `· scrollEv ${scrollEv.value} · upd ${updates.value} ` +
            `· items ${items.value.length}`,
    );

function feedScreen(ctx: ScreenCtx) {
    if (!pumpStarted) {
        pumpStarted = true;
        animate(pump, { duration: 60 * 60 * 1000 });
    }
    const stats = statsLine();
    // La raíz se ancla al shell por insets absolutos: flexGrow no basta —
    // en un padre content-sized el hijo flexGrow crece al contenido
    // (el ScrollView mediría 43k dp de alto y no habría nada que scrollear).
    // ADR-0033: la lista virtualiza a nivel framework — el reconciler
    // materializa solo la ventana visible + overscan, posiciona las filas
    // (absolute, top=index*rowH) y fija el height del contenedor. El feed
    // llega por el @scroll del scroll-view (payload {y,vh} normalizado).
    const listNode = repeat({
        items,
        key: (it: Item) => String(it.id),
        poolSize: BUFFER * 4,
        virtual: { rowHeight: ROW_H, overscan: BUFFER, scroll: scrollFeed },
        render: (it: Item) => ui`
            <row style=${{
                padding: 8, gap: 10, alignItems: "center",
                backgroundColor: it.id % 2 ? "#ffffff" : "#f2f2f6",
            }}>
                <image src=${`https://picsum.photos/seed/e${it.seed}/96/96`} style=${{ width: 52, height: 52 }}/>
                <column style=${{ flexGrow: 1, flexShrink: 1 }}>
                    <text style=${{ fontSize: 13 }}>${it.title}</text>
                    <text style=${{ fontSize: 11, color: "#cc2255" }}>♥ ${it.likes}</text>
                </column>
                <row style=${{ width: barW, height: 5, backgroundColor: "#e66" }}/>
                <switch checked=${it.on}/>
                <button style=${{ height: 100 }} @press=${() => void ctx.router.push(`/item/${it.id}`)}><text>Ver</text></button>
            </row>
        `,
    });
    // La lista queda en flujo normal: el reconciler emite su height
    // (items*rowH) — eso da el rango de scroll. Las filas van absolutas
    // (geometría del contrato virtual, no del estilo de la app).
    return ui`
        <column style=${{ backgroundColor: "#f5f5f7", position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
            <column style=${{ padding: 10, gap: 6, backgroundColor: "#111" }}>
                <text style=${{ color: "#fff", fontSize: 15 }}>Elur stress feed — ${computed(() => `${items.value.length} items`)}</text>
                <text style=${{ color: "#7fd", fontSize: 11 }}>${stats}</text>
                <row style=${{ width: barW, height: 5, backgroundColor: "#4af" }}/>
                <row style=${{ gap: 8 }}>
                    <button style=${{ height: 100 }} @press=${add500}><text>+500</text></button>
                    <button style=${{ height: 100 }} @press=${toggleLive}><text>live</text></button>
                    <button style=${{ height: 100 }} @press=${burst}><text>burst×300</text></button>
                </row>
            </column>
            <scroll-view style=${{ flexGrow: 1, flexShrink: 1 }} @scroll=${onScrollNode}>
                ${listNode}
            </scroll-view>
        </column>
    `;
}

function detailScreen(ctx: ScreenCtx) {
    const id = parseInt(String(ctx.params["id"] ?? "0"), 10) || 0;
    const bars = Array.from({ length: 6 }, () => signal(8));
    const fire = () => {
        bars.forEach((b, i) =>
            withSpring(b, 40 + i * 48, { stiffness: 140, damping: 11 }),
        );
    };
    const item = items.value[id];
    return ui`
        <column style=${{ padding: 14, gap: 10, backgroundColor: "#fff", position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
            <row style=${{ gap: 10 }}>
                <button style=${{ height: 100 }} @press=${() => { log(`BACK tap id=${id}`); void ctx.router.back(); }}><text>← atrás</text></button>
                <button style=${{ height: 100 }} @press=${() => { log(`ANIMAR tap id=${id} runner=${getWorkletRunner() ? "on" : "off"}`); fire(); }}><text>animar</text></button>
            </row>
            <image src=${`https://picsum.photos/seed/e${item ? item.seed : id}/720/360`} style=${{ height: 200, backgroundColor: "#dde" }}/>
            <text style=${{ fontSize: 18 }}>Detalle — ${item ? item.title : `item ${id}`}</text>
            <text style=${{ fontSize: 12, color: "#c25" }}>♥ ${item ? item.likes : signal(0)}</text>
            ${bars.map((b, i) => ui`<row style=${{ width: b, height: 10, backgroundColor: "#39c", marginTop: 4 }}/>`)}
            <text style=${{ fontSize: 11, color: "#777" }}>${statsLine()}</text>
        </column>
    `;
}

const routes = defineRoutes([
    { path: "/", shell: "main", component: async () => ({ default: feedScreen }) },
    { path: "/item/:id", shell: "main", component: async () => ({ default: detailScreen }) },
]);
const shells = defineShells([{ id: "main", kind: "stack" }]);

export function createFeedStressApp() {
    const router = createRouter({ routes, shells });
    return { router, routes, shells, handlers };
}
