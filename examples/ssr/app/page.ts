import { signal, effect } from "@elurjs/core/signals";
import { callAction } from "@elurjs/kit/action";
import { ui, repeat } from "../../../src/ir/ui";
import { worklet, animate, withSpring } from "../../../src/animations";
import type { CanvasCmd } from "../../../src/ir/schema";
import type { Router } from "../../../src/router";

export default function Home({ data, router }: {
    data?: { initial?: number; items?: string[] };
    router: Router;
}) {
    const count = signal(data?.initial ?? 0);
    const list = signal<string[]>(data?.items ?? []);
    const draft = signal("");
    // Canvas (ADR-0020): draw-list reactivo — la barra crece con count.
    const drawing = signal<CanvasCmd[]>([]);
    effect(() => {
        const n = count.value;
        drawing.value = [
            { op: "clear", color: "#f8fafc" },
            { op: "rect", x: 8, y: 8, w: Math.min(20 + n * 14, 270), h: 44, radius: 8, fill: "#6366f1" },
            { op: "circle", x: 240, y: 30, r: 18, stroke: "#f59e0b", lineWidth: 4 },
            { op: "line", x1: 8, y1: 68, x2: 280, y2: 68, stroke: "#cbd5e1", lineWidth: 2 },
            { op: "text", text: `count=${n} · draw-list reactivo`, x: 8, y: 88, color: "#475569", size: 13 },
        ];
    });

    // Estilo reactivo (ADR-0024): color+peso del contador bound a un
    // signal derivado — update-style parcial por clave al cruzar el umbral.
    const hotColor = signal("#0f172a");
    const hotWeight = signal("normal");
    effect(() => {
        const hot = count.value >= 3;
        hotColor.value = hot ? "#e11d48" : "#0f172a";
        hotWeight.value = hot ? "bold" : "normal";
    });

    // Worklet (ADR-0025): pulso de opacity conducido por frame.
    // En SSR no hay runner → no-op; al hidratar arranca con rAF.
    const pulse = signal(0.4);
    animate(
        worklet((t) => { pulse.value = 0.4 + t * 0.6; }, { signals: { pulse } }),
        { duration: 1200, iterations: -1, direction: "alternate", easing: "ease-in-out" },
    );

    // Spring (ADR-0025): fontSize del contador salta con física al +1.
    const counterSize = signal(18);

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
            <text style=${{ color: hotColor, fontWeight: hotWeight, fontSize: counterSize }}>
                Contador: ${count} (≥3 → rojo/bold reactivo)</text>
            <button @press=${() => {
            count.value++;
            withSpring(counterSize, 18 + Math.min(count.value, 12));
        }}>
                <text>+1 (hidrata y sigue)</text>
            </button>
            <canvas width=${300} height=${100} draw=${drawing}/>
            <text style=${{ opacity: pulse, color: "#7c3aed", fontSize: 13 }}>
                pulso por worklet (ADR-0025)</text>
            <row style=${{ gap: 8 }}>
                <text-input placeholder="nuevo item (server action)"
                    value=${draft}
                    enterkey="send" maxlength=${40}
                    @input=${(e: any) => { draft.value = e?.target?.value ?? e ?? ""; }}
                    @select=${(e: any) => { /* ADR-0021: {start,end} */ }}/>
                <button @press=${add}><text>Añadir</text></button>
            </row>
            <column>${repeat({
            items: list,
            key: (i: string) => i,
            render: (i: string) => ui`<row animate=${{ keyframes: [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "translateY(0)" }], duration: 200, easing: "ease-out" }}><text>• ${i}</text></row>`,
        })}</column>
            <button @press=${() => router.push("/items/42")}>
                <text>Ir a item 42 →</text>
            </button>
            <button @press=${() => router.push("/about")}>
                <text>Ir a /about (página kit — reload real)</text>
            </button>
        </column>`;
}
