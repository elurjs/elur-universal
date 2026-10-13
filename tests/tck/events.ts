// tests/tck/events.ts — TCK de eventos de gesto y teclado (ADR-0179):
// longPress, pan, submit, shortcut, key (vocabulario DOM) y keyboard
// password. App aparte del TCK de plataforma para no mover el layout que
// el harness Android ya certifica. Cada carril refleja el último evento
// en un texto con prefijo fijo ("lp:", "pan:", …) que el harness lee por
// el árbol de accesibilidad del SO tras inyectar la entrada real. Los
// contenedores llevan role="group": sin rol (generic) ARIA prohíbe
// nombrarlos y GTK4/AT-SPI omite su `label`. Los textos `key:`/`sc:` van
// al tope: con el IME abierto el pie sale del viewport y uiautomator
// excluye esos nodos del árbol (visibleToUser=false).

import { signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import type { UIResult } from "../../src/ir/ui";
import type { EventEnvelope } from "../../src/events";

export const lpStatus = signal("lp:none");
export const pressStatus = signal("press:0");
export const panStatus = signal("pan:none");
export const submitStatus = signal("submit:none");
export const scStatus = signal("sc:none");
export const keyStatus = signal("key:none");

let presses = 0;
let shortcuts = 0;
let panFirst = "";
let panMoves = 0;

const r = (n: number) => Math.round(n);

export function createEventsTckApp(): UIResult {
    const onLongPress = (e: EventEnvelope<"longPress">) => {
        lpStatus.value = `lp:${r(e.data.x)},${r(e.data.y)}`;
    };
    const onPress = () => { pressStatus.value = `press:${++presses}`; };
    const onPan = (e: EventEnvelope<"pan">) => {
        const d = e.data;
        if (d.phase === "start") { panFirst = "start"; panMoves = 0; }
        if (d.phase === "move") panMoves++;
        panStatus.value = `pan:${panFirst}>${d.phase} n=${panMoves} dx=${r(d.dx)} dy=${r(d.dy)}`;
    };
    const onSubmit = (e: EventEnvelope<"submit">) => {
        submitStatus.value = `submit:${e.data.text}`;
    };
    const onShortcut = (e: EventEnvelope<"shortcut">) => {
        scStatus.value = `sc:${e.data.combo} n=${++shortcuts}`;
    };
    const onKey = (e: EventEnvelope<"key">) => {
        const d = e.data;
        keyStatus.value = `key:${d.key}${d.ctrl ? "+ctrl" : ""}${d.shift ? "+shift" : ""}`;
    };
    return ui`
        <column style=${{ padding: 12, gap: 8, backgroundColor: "#fafafa" }}>
            <text as="h1" style=${{ fontSize: 18 }}>TCK eventos</text>
            <text style=${{ fontSize: 13 }}>${keyStatus}</text>
            <text style=${{ fontSize: 13 }}>${scStatus}</text>
            <column role="group" label="tck:key-box" @key=${onKey}
                style=${{ width: 220, height: 50, backgroundColor: "#dfd" }} />
            <column role="group" label="tck:lp-box" @longPress=${onLongPress} @press=${onPress}
                style=${{ width: 220, height: 70, backgroundColor: "#cde" }} />
            <text style=${{ fontSize: 13 }}>${lpStatus}</text>
            <text style=${{ fontSize: 13 }}>${pressStatus}</text>
            <column role="group" label="tck:pan-box" @pan=${onPan}
                style=${{ width: 320, height: 110, backgroundColor: "#edc" }} />
            <text style=${{ fontSize: 13 }}>${panStatus}</text>
            <text-input placeholder="enviar" label="tck:submit-input" enterkey="send" @submit=${onSubmit}
                style=${{ height: 40, backgroundColor: "#fff", borderColor: "#999", borderWidth: 1 }} />
            <text style=${{ fontSize: 13 }}>${submitStatus}</text>
            <text-input placeholder="clave" label="tck:pw-input" keyboard="password"
                style=${{ height: 40, backgroundColor: "#fff", borderColor: "#999", borderWidth: 1 }} />
            <button label="tck:sc-btn" shortcut="Mod+K" @shortcut=${onShortcut}>atajo Mod+K</button>
        </column>
    `;
}
