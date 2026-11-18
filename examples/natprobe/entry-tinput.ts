// examples/natprobe — probe aislado de text-input (control que crashaba en
// la VM vieja): render + input/submit/select/composition events.
import { mountApp } from "../../src/app/mount";
import { signal, computed } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { createRouter, defineRoutes } from "../../src/router";

const log = (m: string) => {
    console.log("[tinput] " + m);
};

const stateText = signal("evt: —");
const valText = signal("value: —");
const selText = signal("sel: —");
const compText = signal("comp: —");

const STAGE: number = 1;

function screen() {
    const input = STAGE === 0
        ? ui``
        : STAGE === 1
        ? ui`<text-input />`
        : STAGE === 2
            ? ui`<text-input placeholder="escribe aqui" maxlength=${24} />`
            : STAGE === 3
                ? ui`<text-input placeholder="escribe aqui" maxlength=${24}
                    @input=${(e: { data?: { value?: string } }) => {
                        valText.value = "value: " + (e?.data?.value ?? "?");
                        log("input " + JSON.stringify(e?.data));
                    }}
                    @submit=${(e: unknown) => {
                        stateText.value = "evt: submit";
                        log("submit " + JSON.stringify(e));
                    }}
                    @focus=${() => { stateText.value = "evt: focus"; log("focus"); }}
                    @blur=${() => { stateText.value = "evt: blur"; log("blur"); }} />`
                : ui`<text-input placeholder="escribe aqui" maxlength=${24}
                    @input=${(e: { data?: { value?: string } }) => {
                        valText.value = "value: " + (e?.data?.value ?? "?");
                        log("input " + JSON.stringify(e?.data));
                    }}
                    @submit=${(e: unknown) => {
                        stateText.value = "evt: submit";
                        log("submit " + JSON.stringify(e));
                    }}
                    @select=${(e: unknown) => {
                        selText.value = "sel: " + JSON.stringify(e);
                        log("select " + JSON.stringify(e));
                    }}
                    @composition=${(e: unknown) => {
                        compText.value = "comp: " + JSON.stringify(e);
                        log("comp " + JSON.stringify(e));
                    }}
                    @focus=${() => { stateText.value = "evt: focus"; log("focus"); }}
                    @blur=${() => { stateText.value = "evt: blur"; log("blur"); }} />`;
    return ui`
        <column style=${{ gap: 12, padding: 16, backgroundColor: "#111827", flexGrow: 1 }}>
            <text style=${{ color: "#f9fafb", fontSize: 18 }}>tinput s${STAGE}</text>
            ${input}
            <text style=${{ color: "#a5f3fc" }}>${computed(() => stateText.value)}</text>
            <text style=${{ color: "#a5f3fc" }}>${computed(() => valText.value)}</text>
            <text style=${{ color: "#a5f3fc" }}>${computed(() => selText.value)}</text>
            <text style=${{ color: "#a5f3fc" }}>${computed(() => compText.value)}</text>
        </column>`;
}

export const routes = defineRoutes([{ path: "/", component: async () => ({ default: screen }) }]);

const router = createRouter({ routes });
void mountApp({ router, routes, handlers: {} }).then(() => {
    log("mounted");
});
