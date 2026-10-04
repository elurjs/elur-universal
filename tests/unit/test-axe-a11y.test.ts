// @vitest-environment jsdom
// axe-core sobre el backend web (§5 tooling): renderiza una pantalla
// por renderIR y corre el motor de reglas a11y de Deque sobre el DOM
// producido — valida que el vocabulario semántico (ADR-0108/0117) aterriza
// como atributos que un auditor real certifica. jsdom no tiene layout:
// las reglas que lo exigen (color-contrast…) caen en `incomplete`, el
// assert es sobre `violations` (estructurales: names, roles, aria).

import { describe, it, expect } from "vitest";
import axe from "axe-core";
import { renderIR } from "../../src/backends/web";
import { ui } from "../../src/ir/ui";

function mount(app: ReturnType<typeof ui>): HTMLElement {
    const c = document.createElement("div");
    document.body.appendChild(c);
    renderIR({
        container: c, ir: app.document, signals: app.signals, handlers: {},
    });
    return c;
}

async function axeRun(el: HTMLElement): Promise<axe.AxeResults> {
    return await axe.run(el, {
        // document-level (html-has-lang, landmark) no aplica a un
        // subárbol montado; lo que certificamos es el DOM emitido.
        rules: {
            "page-has-heading-one": { enabled: false },
            "landmark-one-main": { enabled: false },
            region: { enabled: false },
        },
    });
}

describe("axe-core sobre el backend web", () => {
    it("pantalla con semántica completa → 0 violaciones", async () => {
        const app = ui`
            <column>
                <text as="h1">Pedidos</text>
                <image src="logo.png" label="Logo Elur"/>
                <button label="Refrescar la lista">
                    <text>Refrescar</text>
                </button>
                <row role="button" label="Ver pedido 42" focusable=${true}>
                    <text>Pedido 42</text>
                </row>
                <switch label="Notificaciones" checked=${true}/>
                <text-input label="Buscar" hint="Nombre del cliente"/>
                <text live="polite">3 pedidos nuevos</text>
                <text accessible=${false}>│</text>
            </column>`;
        const c = mount(app);
        const r = await axeRun(c);
        const ids = r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`);
        expect(ids).toEqual([]);
        c.remove();
    });

    it("pantalla rota → axe detecta las violaciones reales", async () => {
        // image sin label (alt) y nodo clickeable sin nombre — axe debe
        // señalarlas: demuestra que la señal no pasa vacuamente.
        const app = ui`
            <column>
                <image src="logo.png"/>
                <row role="button" focusable=${true}>
                    <image src="i.png" accessible=${false}/>
                </row>
            </column>`;
        const c = mount(app);
        const r = await axeRun(c);
        const ids = r.violations.map((v) => v.id);
        expect(ids).toContain("image-alt");
        c.remove();
    });
});
