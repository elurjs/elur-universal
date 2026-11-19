// examples/natprobe — probe de text-input multiline (swap
// GtkEntry→GtkTextView, ADR-0216): render, input, select, maxlength,
// rows y Enter=salto de línea (sin submit).
import { mountApp } from "../../src/app/mount";
import { signal, computed } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { createRouter, defineRoutes } from "../../src/router";

const log = (m: string) => {
    console.log("[tml] " + m);
};

const stateText = signal("evt: —");
const valText = signal("value: —");
const selText = signal("sel: —");

function screen() {
    return ui`
        <column style=${{ gap: 12, padding: 16, backgroundColor: "#111827", flexGrow: 1 }}>
            <text style=${{ color: "#f9fafb", fontSize: 18 }}>multiline</text>
            <text-input multiline=${true} rows=${4} maxlength=${40}
                style=${{ height: 140 }}
                @input=${(e: { data?: { text?: string } }) => {
                    valText.value = "value: " + (e?.data?.text ?? "?");
                    log("input " + JSON.stringify(e?.data));
                }}
                @select=${(e: unknown) => {
                    selText.value = "sel: " + JSON.stringify(e);
                    log("select " + JSON.stringify(e));
                }}
                @focus=${() => { stateText.value = "evt: focus-ml"; log("focus-ml"); }}
                @blur=${() => { stateText.value = "evt: blur-ml"; log("blur-ml"); }} />
            <text-input placeholder="single"
                @focus=${() => { stateText.value = "evt: focus-1l"; log("focus-1l"); }} />
            <text style=${{ color: "#a5f3fc" }}>${computed(() => stateText.value)}</text>
            <text style=${{ color: "#a5f3fc" }}>${computed(() => valText.value)}</text>
            <text style=${{ color: "#a5f3fc" }}>${computed(() => selText.value)}</text>
        </column>`;
}

export const routes = defineRoutes([{ path: "/", component: async () => ({ default: screen }) }]);

const router = createRouter({ routes });
void mountApp({ router, routes, handlers: {} }).then(() => {
    log("mounted");
});
