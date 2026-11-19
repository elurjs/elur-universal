// examples/natprobe — probe aislado de props a11y: verifica que
// AutomationProperties.* llega al árbol UIA real (name/helptext/
// localizedcontroltype/livesetting/required/datavalid/accessibilityview/
// headinglevel/isenabled/keyboardfocusable + RangeValuePattern).
import { mountApp } from "../../src/app/mount";
import { ui } from "../../src/ir/ui";
import { createRouter, defineRoutes } from "../../src/router";

const log = (m: string) => {
    console.log("[a11y] " + m);
};

function screen() {
    return ui`
        <column style=${{ gap: 12, padding: 16, backgroundColor: "#111827", flexGrow: 1 }}>
            <text style=${{ color: "#f9fafb", fontSize: 18 }}>a11y probe</text>
            <text id="titulo" as="h2" style=${{ color: "#f9fafb" }}>Seccion de prueba</text>
            <slider id="vol" min=${0} max=${10} value=${4}
                valueMin=${0} valueMax=${10} valueNow=${4}
                label="Volumen maestro" hint="ajusta el volumen de salida"
                role="rolpersonalizado" required invalid live="assertive" />
            <text id="estado" label="Leyenda de estado" hint="muestra el estado actual"
                live="polite" focusable style=${{ color: "#a5f3fc" }}>estado</text>
            <text id="oculto" accessible=${false}
                style=${{ color: "#a5f3fc" }}>no debe verse en control view</text>
            <text-input id="campo" maxlength=${4} placeholder="max 4 caracteres" />
            <row id="sel" selected=${true} label="fila seleccionable"
                style=${{ padding: 6, backgroundColor: "#164e63" }}>
                <text style=${{ color: "#f9fafb" }}>item seleccionado</text>
            </row>
            <row id="exp" expanded=${false} label="seccion colapsable"
                style=${{ padding: 6, backgroundColor: "#3b0764" }}
                @action=${(e: { action: string }) => log("action: " + e.action)}>
                <text style=${{ color: "#f9fafb" }}>cabecera expandible</text>
            </row>
            <slider id="voltxt" min=${0} max=${100} value=${42}
                valueText="cuarenta y dos por ciento" label="valor con texto" />
            <button id="b1" label="Nombre a11y del boton" hint="pista del boton">
                <text>Contenido visible</text>
            </button>
            <button id="bd" disabled label="boton deshabilitado">
                <text>Off</text>
            </button>
        </column>`;
}

export const routes = defineRoutes([{ path: "/", component: async () => ({ default: screen }) }]);

const router = createRouter({ routes });
void mountApp({ router, routes, handlers: {} }).then(() => {
    log("mounted");
});
