import { ui } from "../../../../../src/ir/ui";
import type { Router } from "../../../../../src/router";

export default function Item({ params, router }: {
    params: Record<string, string>;
    router: Router;
}) {
    return ui`
        <column style=${{ padding: 24, gap: 12 }}>
            <text as="h1">Item ${params.id}</text>
            <text>Servido por el reconciler universal (SSR), hidratado por adopción.</text>
            <button @press=${() => router.back()}>
                <text>← Volver</text>
            </button>
        </column>`;
}
