// examples/a11ysem — probe §2 update-semantics end-to-end (ADR-0108):
// una pantalla estática que declara cada clave del vocabulario para
// verificar la materialización en AccessibilityNodeInfo on-device
// (contentDescription / roleDescription / accessibilityLiveRegion /
// selected / enabled / hintText). Sin señales: la jerarquía es fija
// para que UiAutomator la lea estable.
import { mountApp } from "../../src/app/mount";
import { ui } from "../../src/ir/ui";

mountApp(ui`
    <column style=${{ flexDirection: "column", padding: 24, gap: 16 }}>
        <text style=${{ fontSize: 20 }}>A11y probe</text>
        <button label="Botón semántico" role="button">
            <text>btn</text>
        </button>
        <text live="polite" label="Región viva">live-node</text>
        <switch checked=${true} label="Interruptor activo"/>
        <text selected=${true} label="Ítem seleccionado">sel</text>
        <button disabled=${true} label="Botón deshabilitado"><text>off</text></button>
        <text hint="Texto de ayuda">hinted</text>
        <text accessible=${false}>Decorativo oculto</text>
        <text-input focusable=${true} focused=${true} label="Campo enfocado" hint="email" />
    </column>
`);
