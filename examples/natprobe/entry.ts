// examples/natprobe — evidencia on-device de ADR-0215/0216 en un solo
// screen: NodeRef.measureInWindow real, switch variant, payload scroll
// {y,x,vh,vw,ch,cw}, endReached/threshold, lista nativa
// horizontal+paging/columns/inverted y refresh — [natprobe] en logcat
// y los mismos valores pintados en pantalla.
import { mountApp } from "../../src/app/mount";
import { signal, computed } from "@elurjs/core/signals";
import { ui, repeat } from "../../src/ir/ui";
import { createRouter, defineRoutes } from "../../src/router";
import type { ScreenCtx } from "../../src/router/screen-host";
import { createNodeRef } from "../../src/runtime/environment";

const rectText = signal("rect: —");
const scrollText = signal("scroll: —");
const scrollKeys = signal("campos: —");
const endCount = signal(0);
const listEndCount = signal(0);
const refreshCount = signal(0);
const listScrollX = signal("listX: —");
const refreshing = signal(false);
const checkVal = signal(false);
const radioVal = signal(false);
const switchVal = signal(false);
const evtText = signal("evt: —");
const inputText = signal("input: —");
const sliderText = signal("slider: —");
const imgText = signal("img: —");

const log = (m: string) => {
    console.log("[natprobe] " + m);
};

const PAGES = [...Array(6)].map((_, i) => ({ id: i, label: "Página " + (i + 1) }));
const TILES = [...Array(15)].map((_, i) => ({ id: i, label: "#" + i }));
const CHAT = [...Array(10)].map((_, i) => ({ id: i, label: "msg " + i }));

const pageList = repeat<{ id: number; label: string }>({
    items: signal(PAGES),
    key: (p) => String(p.id),
    materialization: "host",
    template: (row) => ui`
        <column style=${{
            width: 300, height: 110, margin: 8,
            backgroundColor: "#1d4ed8", alignItems: "center",
            justifyContent: "center",
        }}>
            <text style=${{ color: "#fff", fontSize: 20 }}>${row.label}</text>
        </column>`,
});
pageList.props = { horizontal: true, paging: true };
pageList.style = { height: 140 };
pageList.events = {
    endReached: { handler: "probeListEnd" },
    scroll: { handler: "probeListScroll" },
};

const gridList = repeat<{ id: number; label: string }>({
    items: signal(TILES),
    key: (t) => String(t.id),
    materialization: "host",
    template: (row) => ui`
        <column style=${{
            height: 56, margin: 4, backgroundColor: "#0e7490",
            alignItems: "center", justifyContent: "center",
        }}>
            <text style=${{ color: "#fff" }}>${row.label}</text>
        </column>`,
});
gridList.props = { columns: 3 };
gridList.style = { height: 340 };

const chatList = repeat<{ id: number; label: string }>({
    items: signal(CHAT),
    key: (c) => String(c.id),
    materialization: "host",
    template: (row) => ui`
        <row style=${{ padding: 10, backgroundColor: "#374151" }}>
            <text style=${{ color: "#e5e7eb" }}>${row.label}</text>
        </row>`,
});
chatList.props = { inverted: true };
chatList.style = { height: 180 };

const handlers: Record<string, (e?: unknown) => void> = {
    probeListEnd: () => {
        listEndCount.value++;
        log("list endReached x" + listEndCount.value);
    },
    probeScroll: (e) => {
        const d = (e as { data?: Record<string, unknown> })?.data ?? {};
        scrollText.value =
            `scroll: y=${Math.round(Number(d.y ?? 0))} x=${Math.round(Number(d.x ?? 0))}`;
        scrollKeys.value =
            `campos: y,x=${d.x !== undefined} vh=${d.vh !== undefined} vw=${d.vw !== undefined} ch=${d.ch !== undefined} cw=${d.cw !== undefined}`;
    },
    probeListScroll: (e) => {
        const d = (e as { data?: Record<string, unknown> })?.data ?? {};
        listScrollX.value =
            `listX: ${Math.round(Number(d.x ?? 0))} cw=${Math.round(Number(d.cw ?? 0))} vw=${Math.round(Number(d.vw ?? 0))}`;
        log(listScrollX.value);
    },
    probeEnd: () => {
        endCount.value++;
        log("scroll-view endReached x" + endCount.value);
    },
    probeRefresh: () => {
        refreshCount.value++;
        refreshing.value = true;
        log("refresh x" + refreshCount.value);
        setTimeout(() => { refreshing.value = false; }, 2500);
    },
    probeEvt: (e) => {
        const d = (e as { data?: Record<string, unknown> })?.data ?? {};
        evtText.value = `evt: ${JSON.stringify(d).slice(0, 42)}`;
        log("evt " + evtText.value);
    },
    probeInput: (e) => {
        const d = (e as { data?: Record<string, unknown> })?.data ?? {};
        inputText.value = `input: ${JSON.stringify(d).slice(0, 42)}`;
        log("input " + inputText.value);
    },
    probeSlider: (e) => {
        const d = (e as { data?: Record<string, unknown> })?.data ?? {};
        sliderText.value = `slider: ${d.value}`;
        log(sliderText.value);
    },
    probeImgLoad: (e) => {
        const d = (e as { data?: Record<string, unknown> })?.data ?? {};
        imgText.value = `img: load ${JSON.stringify(d)}`;
        log(imgText.value);
    },
    probeImgErr: (e) => {
        const d = (e as { data?: Record<string, unknown> })?.data ?? {};
        imgText.value = `img: error ${JSON.stringify(d)}`;
        log(imgText.value);
    },
};

const probeNamed = (name: string) => (e?: unknown) => {
    const d = (e as { data?: Record<string, unknown> })?.data ?? {};
    evtText.value = `evt ${name}: ${JSON.stringify(d).slice(0, 40)}`;
    log(evtText.value);
};

export const routes = defineRoutes([
    { path: "/", component: async () => ({ default: probeScreen }) },
]);

function probeScreen(_ctx: ScreenCtx) {
    try {
        return probeScreenInner();
    } catch (e) {
        log("FALLO factory: " + (e as Error).message + "\n" + (e as Error).stack);
        throw e;
    }
}

const STAGE: number = 3;

function probeScreenInner() {
    if (STAGE === 0) return ui`<column><text>hola</text></column>`;
    if (STAGE === 5) return ui`<column><text-input placeholder="escribe…" /></column>`;
    const btnRef = createNodeRef();
    const evtRef = createNodeRef();
    setTimeout(() => {
        void evtRef.measureInWindow().then((r) => {
            log(`evtbtn x=${Math.round(r.x)} y=${Math.round(r.y)} w=${Math.round(r.width)} h=${Math.round(r.height)}`);
        });
    }, 1500);
    const measure = () => {
        void btnRef.measureInWindow().then((r) => {
            const s = `rect: x=${Math.round(r.x)} y=${Math.round(r.y)} w=${Math.round(r.width)} h=${Math.round(r.height)}`;
            rectText.value = s;
            log("measureInWindow " + s);
        });
    };
    const doc = ui`
        <scroll-view id="root" style=${{ flexGrow: 1, backgroundColor: "#111827" }}>
        <column style=${{ gap: 10, padding: 14 }}>
            <text style=${{ color: "#f9fafb", fontSize: 18 }}>natprobe</text>

            <button ref=${btnRef} @press=${measure} label="medir">
                <text>Medir este botón</text>
            </button>
            <text style=${{ color: "#a5f3fc" }}>${computed(() => rectText.value)}</text>

            <button id="evtbtn" ref=${evtRef} style=${{ height: 40 }}
                @press=${(e: unknown) => probeNamed("press")(e)}
                @hover=${(e: unknown) => probeNamed("hover")(e)}
                @pointer=${(e: unknown) => probeNamed("pointer")(e)}
                @contextMenu=${(e: unknown) => probeNamed("contextMenu")(e)}
                @longPress=${(e: unknown) => probeNamed("longPress")(e)}
                @pan=${(e: unknown) => probeNamed("pan")(e)}
                @pinch=${(e: unknown) => probeNamed("pinch")(e)}
                @key=${(e: unknown) => probeNamed("key")(e)}
                @focus=${(e: unknown) => probeNamed("focus")(e)}
                @blur=${(e: unknown) => probeNamed("blur")(e)}>
                <text>eventos</text>
            </button>

            <text spans=${[
                { start: 0, end: 5, style: { fontWeight: "bold", color: "#fbbf24" } },
                { start: 10, end: 16, style: { color: "#38bdf8", textDecoration: "underline" }, href: "https://elur.dev/spans" },
            ]}>spans con enlace azul</text>

            <row style=${{ gap: 14, height: 44, alignItems: "center" }}>
                <switch checked=${switchVal} @change=${(e: { data?: { checked?: boolean } }) => {
                    switchVal.value = e?.data?.checked === true;
                    log("switch → " + switchVal.value);
                }} />
                <switch variant="checkbox" checked=${checkVal} @change=${(e: { data?: { checked?: boolean } }) => {
                    checkVal.value = e?.data?.checked === true;
                    log("checkbox → " + checkVal.value);
                }} />
                <switch variant="radio" checked=${radioVal} @change=${(e: { data?: { checked?: boolean } }) => {
                    radioVal.value = e?.data?.checked === true;
                    log("radio → " + radioVal.value);
                }} />
            </row>

            <text style=${{ color: "#f9fafb" }}>input/slider/image</text>
            ${STAGE >= 4 ? ui`<text-input placeholder="escribe…" />` : ""}
            <text style=${{ color: "#a5f3fc" }}>${computed(() => inputText.value)}</text>
            <text style=${{ color: "#a5f3fc" }}>${computed(() => evtText.value)}</text>
            <slider min=${0} max=${10} @change=${(e: unknown) => handlers.probeSlider(e)} />
            <text style=${{ color: "#a5f3fc" }}>${computed(() => sliderText.value)}</text>
            <row style=${{ gap: 8, height: 52 }}>
                <image src="file:///C:/elur/generated/probe-ok.png"
                    style=${{ width: 48, height: 48 }}
                    @load=${(e: unknown) => handlers.probeImgLoad(e)}
                    @error=${(e: unknown) => handlers.probeImgErr(e)} />
                <image src="file:///C:/no-existe.png"
                    fallbackSrc="file:///C:/elur/generated/probe-ok.png"
                    style=${{ width: 48, height: 48 }}
                    @load=${(e: unknown) => handlers.probeImgLoad(e)}
                    @error=${(e: unknown) => handlers.probeImgErr(e)} />
                <image src="file:///C:/no-existe-nunca.png"
                    style=${{ width: 48, height: 48 }}
                    @load=${(e: unknown) => handlers.probeImgLoad(e)}
                    @error=${(e: unknown) => handlers.probeImgErr(e)} />
            </row>
            <text style=${{ color: "#a5f3fc" }}>${computed(() => imgText.value)}</text>
            <button disabled=${true}><text>disabled</text></button>
            <text maxLines=${1} textOverflow="ellipsis"
                style=${{ color: "#9ca3af" }}>
                línea larga que debe truncarse con ellipsis en una sola línea de texto visible
            </text>

            <text style=${{ color: "#a5f3fc" }}>${computed(() => scrollText.value)}</text>
            <text style=${{ color: "#a5f3fc" }}>${computed(() => listScrollX.value)}</text>
            <text style=${{ color: "#a5f3fc" }}>${computed(() => scrollKeys.value)}</text>
            <text style=${{ color: "#fcd34d" }}>
                ${computed(() => `endReached x${endCount.value} · listEnd x${listEndCount.value} · refresh x${refreshCount.value}`)}
            </text>

            ${STAGE >= 3 ? ui`
            <text style=${{ color: "#f9fafb" }}>lista horizontal + paging</text>
            ${pageList}
            <text style=${{ color: "#f9fafb" }}>lista columns=3</text>
            ${gridList}
            <text style=${{ color: "#f9fafb" }}>lista inverted</text>
            ${chatList}` : ""}
            <text style=${{ color: "#6b7280" }}>fin — endReached debió disparar</text>
        </column>
        </scroll-view>
    `;
    const root = doc.document.root;
    if (STAGE >= 2) {
        root.props = root.props ?? {};
        root.props.endReachedThreshold = 0.9;
        root.props.refreshing = { kind: "signal", signal: "probeRefreshing" };
        doc.signals["probeRefreshing"] = refreshing;
        root.events = root.events ?? {};
        root.events.scroll = { handler: "probeScroll" };
        root.events.endReached = { handler: "probeEnd" };
        root.events.refresh = { handler: "probeRefresh" };
    }
    return doc;
}

const router = createRouter({ routes });
void mountApp({ router, routes, handlers }).then(() => {
    log("mounted");
    setTimeout(() => log("viewport listo para medir"), 1200);
});
