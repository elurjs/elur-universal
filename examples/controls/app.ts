// Primitivas switch + slider + image — mismo source en web y Android.

import { signal } from "@elurjs/core/signals";
import { ui, type UIResult } from "../../src/ir/ui";

// PNG 1×1 rojo (data URI — funciona igual en img.src que en decodeBitmap)
const PIXEL =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export function createControlsApp(): UIResult {
    const enabled = signal(false);
    const volume = signal(40);

    const onToggle = (v?: unknown) => { enabled.value = v === true || v === "true"; };
    const onSlide = (v?: unknown) => {
        const n = typeof v === "number" ? v : parseFloat(String(v ?? "0"));
        if (!isNaN(n)) volume.value = n;
    };

    return ui`
        <column id="root" style=${{ gap: 16, padding: 16 }}>
            <text as="h1">Controles</text>
            <row style=${{ gap: 8 }}>
                <switch @change=${onToggle} />
                <text>Switch: ${enabled}</text>
            </row>
            <slider min=${0} max=${100} value=${40} @input=${onSlide} />
            <text>Volumen: ${volume}</text>
            <image src=${PIXEL} style=${{ width: 64, height: 64 }} />
        </column>
    `;
}
