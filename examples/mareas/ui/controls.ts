// Controles con la identidad de Mareas: botón píldora y selector
// segmentado. `selected` expone el estado a lectores de pantalla.
import { computed } from "@elurjs/core/signals";
import { ui, type UIResult } from "../../../src/ir/ui";
import { c, type } from "../theme";

type Read<T> = { readonly value: T };

/** Botón píldora. `filled` invierte tinta y papel (estado activo). */
export function pill(label: Read<string> | string, filled: Read<boolean>, onPress: () => void, accent = false): UIResult {
    const ink = accent ? c.light : c.ink;
    return ui`
        <button selected=${filled} @press=${onPress}
                style=${{
            backgroundColor: computed(() => (filled.value ? ink.value : c.paper.value)),
            borderWidth: 1.5,
            borderStyle: "solid",
            borderColor: computed(() => (filled.value || accent ? ink.value : c.rule.value)),
            borderRadius: 999, paddingInline: 18, paddingBlock: 10,
        }}>
            <text style=${{ ...type.body(), lineHeight: 1.2, color: computed(() => (filled.value ? c.paper.value : ink.value)) }}>${label}</text>
        </button>`;
}

export type Option = { label: Read<string> | string; on: Read<boolean>; pick: () => void };

/** Selector segmentado: una opción activa entre varias. */
export function segmented(options: Option[]): UIResult {
    return ui`
        <row style=${{ gap: 8, flexWrap: "wrap" }}>
            ${options.map((o) => pill(o.label, o.on, o.pick))}
        </row>`;
}

/** Sección con encabezado h2 y contenido. */
export function group(title: Read<string>, body: UIResult): UIResult {
    return ui`
        <column as="section" style=${{ gap: 12 }}>
            <text as="h2" style=${type.h3()}>${title}</text>
            ${body}
        </column>`;
}
