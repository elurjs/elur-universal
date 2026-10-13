// tests/tck/platform.ts
// TCK de plataforma (U17/ADR-0071) — app documento que ejercita todos los
// carriles verificables on-device por el harness cli/tck-platform.mjs:
//
//   · imágenes: remote OK / remote lenta (delay) / remote muerta (puerto
//     cerrado → placeholder + error log) / data: URI / asset empaquetado.
//   · lista nativa (materialization "host") con imágenes remotas por fila —
//     reciclaje real + single-flight + LRU bajo scroll sostenido. La lista
//     es hija DIRECTA del scroll-view: el host la mide al alto del viewport
//     y ella es la scroller real (contrato ADR-0054, igual que feedstress).
//   · IME: text-input real (el harness verifica mInputShown + texto).
//   · a11y: label→contentDescription, as=h1→heading, accessible=false.
//   · dir: dir=rtl sobre un text fija textDirection del TextView — el
//     mismo contenido se alinea a la derecha (comprobable por screenshot).
//   · fuentes: fontFamily serif/monospace sobre TextView.typeface.
//
// El servidor de imágenes lo corre el harness en 10.0.2.2:8377 (host desde
// el emulador) — determinista, sin dependencia de internet. Cleartext hacia
// ese host está permitido por network_security_config.xml.

import { signal } from "@elurjs/core/signals";
import { ui, repeat } from "../../src/ir/ui";
import type { UIResult } from "../../src/ir/ui";
import type { IRNode } from "../../src/ir/schema";

// El emulador Android alcanza al harness como 10.0.2.2; en Linux el
// host es loopback directo.
const BRIDGE = (globalThis as { ElurBridge?: { platform?: string } }).ElurBridge;
const NET_HOST = BRIDGE?.platform === "linux" ? "127.0.0.1" : "10.0.2.2";
const HOST = `http://${NET_HOST}:8377`;

// PNG 1×1 rojo — mismo carril data: que controls/app.ts.
const PIXEL_RED =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const ROW_H = 72;

// Items de la lista nativa: el campo `img` alimenta el src por fila —
// URLs distintas por item ejercitan single-flight + LRU por bytes real.
type RowItem = { id: number; title: string; img: string; bg: string };
const items = signal<RowItem[]>(
    Array.from({ length: 150 }, (_, i) => ({
        id: i,
        title: `fila ${i}`,
        img: `${HOST}/img.png?seed=${i}`,
        bg: i % 2 === 0 ? "#ffffff" : "#f0f4ff",
    }))
);

const scrollFeed = signal({ y: 0, vh: 0, ty: undefined as number | undefined });

// Carril i18n (U20): la entry rellena estas señales tras `ready` — la
// negociación de locale/tz con el módulo nativo "i18n" va dentro. El
// harness compara los textos con el corpus ECMA-402 del locale
// negociado (tck:i18n-locale dice cuál se resolvió).
export const i18nLocale = signal("");
export const i18nNum = signal("");
export const i18nDate = signal("");
export const i18nPlural = signal("");
export const i18nDir = signal("");
const onScrollNode = (e: { data?: { y?: number; vh?: number; ty?: number } }) => {
    const d = e?.data;
    scrollFeed.value = { y: d?.y ?? 0, vh: d?.vh ?? 0, ty: d?.ty };
};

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
            style: { width: 48, height: 48 },
        },
        {
            type: "text",
            style: { fontSize: 13 },
            text: { binding: { kind: "signal", signal: "title" }, initial: "" },
        },
    ],
};

export function createPlatformTckApp(): UIResult {
    const listNode = repeat({
        items,
        key: (it: RowItem) => String(it.id),
        template: rowTemplate,
        materialization: "host",
        poolSize: 24,
        virtual: { rowHeight: ROW_H, overscan: 6, scroll: scrollFeed },
    });

    return ui`
        <column style=${{ backgroundColor: "#f5f5f7", position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
            <column style=${{ padding: 12, gap: 10 }}>
                <text as="h1" label="tck:title" style=${{ fontSize: 18 }}>TCK plataforma</text>

                <text label="tck:lane-images" style=${{ fontSize: 12, color: "#555" }}>carriles de imagen</text>
                <row style=${{ gap: 8 }}>
                    <image src=${`${HOST}/img.png?lane=remote`} label="tck:img-remote" style=${{ width: 56, height: 56, backgroundColor: "#dde" }} />
                    <image src=${`${HOST}/img.png?lane=slow&hold=1`} label="tck:img-slow" style=${{ width: 56, height: 56, backgroundColor: "#dde" }} />
                    <image src=${`http://${NET_HOST}:9/dead.png`} label="tck:img-error" style=${{ width: 56, height: 56, backgroundColor: "#dde" }} />
                    <image src=${PIXEL_RED} label="tck:img-data" style=${{ width: 56, height: 56 }} />
                    <image src="tck_pixel.png" label="tck:img-asset" style=${{ width: 56, height: 56 }} />
                </row>

                <text label="tck:lane-rtl" style=${{ fontSize: 12, color: "#555" }}>dirección</text>
                <row dir="ltr" style=${{ gap: 4 }}>
                    <text label="tck:ltr-a" style=${{ width: 60, backgroundColor: "#eee" }}>LTR-A</text>
                    <text label="tck:ltr-b" style=${{ width: 60, backgroundColor: "#ddd" }}>LTR-B</text>
                </row>
                <row dir="rtl" style=${{ gap: 4 }}>
                    <text label="tck:rtl-a" style=${{ width: 60, backgroundColor: "#eee" }}>RTL-A</text>
                    <text label="tck:rtl-b" style=${{ width: 60, backgroundColor: "#ddd" }}>RTL-B</text>
                </row>
                <text dir="ltr" label="tck:dir-ltr" style=${{ width: 200, fontSize: 15, backgroundColor: "#eef" }}>misma linea 123</text>
                <text dir="rtl" label="tck:dir-rtl" style=${{ width: 200, fontSize: 15, backgroundColor: "#eef" }}>misma linea 123</text>

                <text label="tck:lane-font" style=${{ fontSize: 12, color: "#555" }}>fuentes</text>
                <row style=${{ gap: 8 }}>
                    <text label="tck:font-serif" style=${{ fontFamily: "serif", fontSize: 14 }}>serif Aa</text>
                    <text label="tck:font-mono" style=${{ fontFamily: "monospace", fontSize: 14 }}>mono Aa</text>
                </row>

                <text label="tck:lane-ime" style=${{ fontSize: 12, color: "#555" }}>IME</text>
                <text-input placeholder="tck input" label="tck:input" style=${{ height: 48, backgroundColor: "#fff", borderColor: "#999", borderWidth: 1, padding: 8 }} />

                <text label="tck:lane-a11y-hidden" accessible=${false} style=${{ fontSize: 12 }}>nodo oculto a11y</text>

                <text label="tck:lane-i18n" style=${{ fontSize: 12, color: "#555" }}>i18n — perfil host-delegado</text>
                <text label="tck:i18n-locale" style=${{ fontSize: 13 }}>${i18nLocale}</text>
                <text label="tck:i18n-num" style=${{ fontSize: 13 }}>${i18nNum}</text>
                <text label="tck:i18n-date" style=${{ fontSize: 13 }}>${i18nDate}</text>
                <text label="tck:i18n-plural" style=${{ fontSize: 13 }}>${i18nPlural}</text>
                <text label="tck:i18n-dir" style=${{ fontSize: 13 }}>${i18nDir}</text>

                <text label="tck:lane-list" style=${{ fontSize: 12, color: "#555" }}>lista nativa — reciclaje</text>
            </column>
            <scroll-view style=${{ flexGrow: 1, flexShrink: 1 }} @scroll=${onScrollNode}>
                ${listNode}
            </scroll-view>
        </column>
    `;
}
