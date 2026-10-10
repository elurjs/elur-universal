// examples/a11ylive — probe live-region announce (ADR-0108 `live`):
// el texto cambia por señal a los 1.2s — gtk_accessible_announce debe
// emitir el evento AT-SPI correspondiente con prioridad polite.
import { mountApp } from "../../src/app/mount";
import { ui } from "../../src/ir/ui";
import { signal } from "@elurjs/core/signals";

const msg = signal("en espera");

mountApp(ui`
    <column style=${{ flexDirection: "column", padding: 24, gap: 16 }}>
        <text live="polite" label="Estado">${() => msg.value}</text>
    </column>
`);

setTimeout(() => {
    msg.value = "registro guardado";
}, 1200);

setTimeout(() => {
    msg.value = "segundo aviso";
}, 4000);
