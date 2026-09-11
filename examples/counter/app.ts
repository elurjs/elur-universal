// examples/counter/app.ts — Tracer bullet M0.6
// El MISMO source corre en web (V8) y Android (QuickJS-ng / Hermes).
// ui`` → IRDocument → reconciler → Display List → backend.

import { signal } from "@elurjs/core/signals";
import { ui, type UIResult } from "../../src/ir/ui";

export function createCounterApp(): UIResult {
    const count = signal(0);

    function inc() {
        count.value = (count.value as number) + 1;
    }

    return ui`
        <column id="root" style=${{ gap: 12, padding: 16 }}>
            <text as="h1">Contador: ${count}</text>
            <button @press=${inc}><text>+ Incrementar</text></button>
        </column>
    `;
}
