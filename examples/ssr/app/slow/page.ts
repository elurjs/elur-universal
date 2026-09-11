import { ui } from "../../../../src/ir/ui";
import type { Router } from "../../../../src/router";

export default function Slow({ data, router }: {
    data?: { at?: string };
    router: Router;
}) {
    return ui`
        <column style=${{ padding: 24, gap: 12 }}>
            <text as="h1">Ruta lenta (streaming)</text>
            <text>Loader resuelto en: ${data?.at ?? "…"}</text>
            <button @press=${() => router.back()}>
                <text>← Volver</text>
            </button>
        </column>`;
}
