import { signal } from "@elurjs/core/signals";
import { callAction } from "@elurjs/kit/action";
import { ui, repeat } from "../../../src/ir/ui";
import type { Router } from "../../../src/router";

export default function Home({ data, router }: {
    data?: { initial?: number; items?: string[] };
    router: Router;
}) {
    const count = signal(data?.initial ?? 0);
    const list = signal<string[]>(data?.items ?? []);
    const draft = signal("");

    const add = async () => {
        const res = await callAction(
            "addItem",
            [{ title: draft.value }],
            { page: "/" },
        ) as { items?: string[] } | null;
        if (res && Array.isArray(res.items)) {
            list.value = res.items;
            draft.value = "";
        }
    };

    return ui`
        <column style=${{ padding: 24, gap: 12 }}>
            <text as="h1">Elur SSR universal</text>
            <text>Contador: ${count}</text>
            <button @press=${() => { count.value++; }}>
                <text>+1 (hidrata y sigue)</text>
            </button>
            <row style=${{ gap: 8 }}>
                <text-input placeholder="nuevo item (server action)"
                    value=${draft}
                    @input=${(e: any) => { draft.value = e?.target?.value ?? ""; }}/>
                <button @press=${add}><text>Añadir</text></button>
            </row>
            <column>${repeat({
        items: list,
        key: (i: string) => i,
        render: (i: string) => ui`<row><text>• ${i}</text></row>`,
    })}</column>
            <button @press=${() => router.push("/items/42")}>
                <text>Ir a item 42 →</text>
            </button>
            <button @press=${() => router.push("/about")}>
                <text>Ir a /about (página kit — reload real)</text>
            </button>
        </column>`;
}
