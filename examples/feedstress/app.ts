// Elur Stress Feed — app de estrés REAL compartida (web + Android).
// Mismo source en ambos targets: feed virtualizado con imágenes de red,
// updates en vivo por signal, un worklet por frame (rAF en web /
// Choreographer en Android) y nav a detalle con springs.
//
// El payload de scroll difiere por plataforma: Android lo reporta como
// handler global "onScroll" (string en px físicos + "onDensity" una vez);
// web llega por @scroll DOM (Event → scrollTop, ya en px lógicos).
// Ambos se normalizan a unidades lógicas (dp) antes de virtualizar.

import { signal, computed, batch, watch } from "@elurjs/core/signals";
import type { Signal } from "@elurjs/core/signals";
import { ui, repeat } from "../../src/ir/ui";
import type { IRNode } from "../../src/ir/schema";
import { createRouter, defineRoutes, defineShells } from "../../src/router";
import type { ScreenCtx } from "../../src/router/screen-host";
import { worklet, animate, withSpring, getWorkletRunner } from "../../src/animations/index";

const now = () => Date.now();
const log = (m: string) => console.log(`[feed] ${m}`);

// ── Modelo ────────────────────────────────────────────────────────────

const ROW_H = 72; // unidades lógicas por fila (dp Android / px web)
const BUFFER = 12; // filas extra arriba/abajo del viewport

// ADR-0054 — los items son el CONTRATO DE DATOS de la fila template:
// cada bind de la plantilla referencia un campo por nombre. Los signals
// por item viajan desenvueltos (peek) y suscriben list-update en el
// path nativo — el JS path los enlaza directo. `img`/`bg` se precomputan
// porque la plantilla no evalúa expresiones: solo nombra campos.
type Item = {
    id: number;
    title: string;
    alabel: string;
    vlabel: string;
    seed: number;
    img: string;
    bg: string;
    likes: Signal<number>;
    on: Signal<boolean>;
};

function makeItem(id: number): Item {
    const seed = (id * 7919) % 1000;
    const title = `Publicación #${id} — ${["foto", "video", "post", "noticia"][id % 4]}`;
    return {
        id,
        title,
        alabel: `Marcar ${title}`,
        vlabel: `Ver ${title}`,
        seed,
        img: `https://picsum.photos/seed/e${seed}/96/96`,
        bg: id % 2 ? "#ffffff" : "#f2f2f6",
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
// ADR-0054: con la lista nativa el RecyclerView reporta scrollFeed
// directo (la scroll-view ancestro ya no scrollea) — el contador de
// eventos se deriva del feed para que sea igual en ambos paths.
watch(scrollFeed, () => { scrollEv.value++; });
// Path JS: la scroll-view reporta {y,vh} y alimenta el binding.
const onScrollNode = (e?: unknown) => {
    const d = (e as { data?: { y?: number; vh?: number; ty?: number } } | undefined)?.data;
    scrollFeed.value = { y: d?.y ?? 0, vh: d?.vh ?? 0, ty: d?.ty };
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
    {
        signals: { barW, fps, liveOn, visible, updates },
        // pump es heartbeat del JsThread: sus signals no tienen binds
        // compositor → nunca es elegible al runner UI (ADR-0087
        // §elegibilidad) y sus capturas de closure (f, fT0, now) viven
        // solo en el hilo principal. El linter las exige explícitas.
        __mainCaptures: ["f", "fT0", "now"],
    },
);
// animate() se dispara en el primer mount de feedScreen: el runner lo
// instala el composition root (createEmbeddedHost / rAF lazy en web) y
// este módulo evalúa antes — a nivel de módulo sería no-op permanente.
let pumpStarted = false;

// ── Controles ─────────────────────────────────────────────────────────

const burst = () => {
    log(`BURST tap items=${items.value.length}`);
    batch(() => {
        for (const it of items.value.slice(0, 300)) it.likes.value++;
    });
    updates.value += 300;
};
const add500 = () => {
    const base = items.value.length;
    log(`+500 tap items=${base} → ${base + 500}`);
    items.value = items.value.concat(
        Array.from({ length: 500 }, (_, i) => makeItem(base + i)),
    );
};
const toggleLive = () => {
    liveOn.value = !liveOn.value;
    log(`LIVE tap → ${liveOn.value}`);
};

// ── Router + screens ──────────────────────────────────────────────────

const statsLine = () =>
    computed(
        () =>
            `fps ${fps.value} · vis ${visible.value.start}-${visible.value.end} ` +
            `· scrollEv ${scrollEv.value} · upd ${updates.value} ` +
            `· items ${items.value.length}`,
    );

// ADR-0125: el button no trae cromo en ningún target (web lo reseta,
// Android background=null) — el aspecto sale entero del estilo.
const pillBtn = { height: 48, backgroundColor: "#2b2b33", paddingInline: 14, borderRadius: 8 };
const pillText = { color: "#e8e8ee" };

// ADR-0054 — fila template: un IRNode con binds por NOMBRE de campo.
// El mismo IR corre en los tres paths: nativo (RecyclerView la compila
// una vez y bindea fields), JS (signals por campo enlazados a cada fila)
// y web (mismo JS path). Un press de fila despacha con `data.key`.
const rowTemplate: IRNode = {
    type: "row",
    style: {
        padding: 8,
        gap: 10,
        alignItems: "center",
        backgroundColor: { kind: "signal", signal: "bg" },
    },
    children: [
        {
            type: "image",
            props: { src: { kind: "signal", signal: "img" } },
            style: { width: 52, height: 52 },
        },
        {
            type: "column",
            // Sin flexShrink: el mini-flex de fila nativa no lo expresa
            // (ADR-0061) — weight+0dp ya fija la medida.
            style: { flexGrow: 1 },
            children: [
                {
                    type: "text",
                    style: { fontSize: 13 },
                    text: {
                        binding: { kind: "signal", signal: "title" },
                        initial: "",
                    },
                },
                {
                    type: "text",
                    style: { fontSize: 11, color: "#cc2255" },
                    text: {
                        binding: {
                            kind: "template",
                            parts: ["♥ ", ""],
                            expressions: [{ signal: "likes" }],
                        },
                        initial: "",
                    },
                },
            ],
        },
        {
            type: "switch",
            // §1.4: label bindea al campo estático del item → TalkBack
            // anuncia "Marcar Publicación #N — tipo" (no genérico).
            props: {
                checked: { kind: "signal", signal: "on" },
                label: { kind: "signal", signal: "alabel" },
            },
            events: { change: { handler: "rowToggle" } },
        },
        {
            type: "button",
            // paddingLeft/Right, no paddingInline: en filas nativas el
            // padding de hoja lo aplica applyRowPadding, que solo entiende
            // longhands físicas (ElurListView).
            style: { height: 40, backgroundColor: "#2b2b33", paddingLeft: 12, paddingRight: 12, borderRadius: 8 },
            props: { label: { kind: "signal", signal: "vlabel" } },
            events: { press: { handler: "feedRow" } },
            children: [{ type: "text", text: "Ver", style: { ...pillText, fontSize: 13 } }],
        },
    ],
};

function feedScreen(ctx: ScreenCtx) {
    if (!pumpStarted) {
        pumpStarted = true;
        animate(pump, { duration: 60 * 60 * 1000 });
    }
    const stats = statsLine();
    // El press de fila llega con data.key (payload del item ligado) —
    // mismo envelope en nativo (dispatchRowEvent) y en JS (attach-event
    // payload mergeado al data del envelope).
    handlers["feedRow"] = (e) => {
        const key = (e as { data?: { key?: string } } | undefined)?.data?.key;
        log(`feedRow tap key=${String(key)}`);
        if (key !== undefined) void ctx.router.push(`/item/${key}`);
    };
    // El estado del switch vive en el modelo (item.on) — sin write-back
    // el toggle es efímero y el reciclaje lo resetea al rebind.
    handlers["rowToggle"] = (e) => {
        const d = (e as { data?: { key?: string; checked?: boolean } } | undefined)?.data;
        if (d?.key === undefined || d.checked === undefined) return;
        const it = items.value.find((i) => String(i.id) === d.key);
        log(`rowToggle key=${d.key} on=${d.checked}`);
        if (it) it.on.value = d.checked;
    };
    // ADR-0054: policy "native" + filas template → en Android el
    // RecyclerView posee ventana/recycle/bind (cero ops por fila en
    // scroll); en web —o sin la cap— cae al path JS (ventana + pool
    // estructural) con el MISMO IR. La lista queda dentro de scroll-view:
    // en nativo el hijo se mide al alto exacto del viewport (la lista es
    // la scroller real); en JS el scroll-view reporta el feed igual.
    const listNode = repeat({
        items,
        key: (it: Item) => String(it.id),
        template: rowTemplate,
        materialization: "host",
        poolSize: BUFFER * 4,
        virtual: { rowHeight: ROW_H, overscan: BUFFER, scroll: scrollFeed },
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
                    <button style=${pillBtn} label="Añadir 500 publicaciones" @press=${add500}><text style=${pillText}>+500</text></button>
                    <button style=${pillBtn} label="Alternar actualizaciones en vivo" @press=${toggleLive}><text style=${pillText}>live</text></button>
                    <button style=${pillBtn} label="Ráfaga de 300 actualizaciones" @press=${burst}><text style=${pillText}>burst×300</text></button>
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
                <button style=${pillBtn} label="Volver al feed" @press=${() => { log(`BACK tap id=${id}`); void ctx.router.back(); }}><text style=${pillText}>← atrás</text></button>
                <button style=${pillBtn} label="Animar barras" @press=${() => { log(`ANIMAR tap id=${id} runner=${getWorkletRunner() ? "on" : "off"}`); fire(); }}><text style=${pillText}>animar</text></button>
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
