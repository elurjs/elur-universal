import { ui } from "../../../../src/ir/ui";

export default function Loading() {
    return ui`
        <column style=${{ padding: 24, gap: 12 }}>
            <text as="h2">Cargando /slow…</text>
            <text>El shell llegó en el primer chunk; el contenido real viene
                detrás por streaming.</text>
        </column>`;
}
