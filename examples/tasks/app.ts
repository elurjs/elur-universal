// Elur Tasks Pro — app real MVP: lista keyed (repeat), text-input,
// switch por fila, tabs (pendientes/hechas) + stack detail.
// Mismo source en web y Android: los handlers reciben EventEnvelope
// (ADR-0047) — ev.data tipado, sin ramas por plataforma.

import { signal, computed } from "@elurjs/core/signals";
import { ui, repeat } from "../../src/ir/ui";
import { createRouter, defineRoutes, defineShells } from "../../src/router";
import type { ScreenCtx } from "../../src/router/screen-host";

type Task = { id: number; title: string; done: boolean };

const tasks = signal<Task[]>([
    { id: 1, title: "Comprar leche", done: false },
    { id: 2, title: "Responder emails", done: true },
    { id: 3, title: "Revisar el PR de navegación", done: false },
    { id: 4, title: "Actualizar el plan", done: true },
]);
let nextId = 5;

import type { EventEnvelope } from "../../src/events";

// ADR-0047: el envelope es uniforme — data tipado por vocabulario,
// sin parseos por plataforma.
const textOf = (e: unknown): string =>
    (e as EventEnvelope<"input"> | undefined)?.data?.text ?? "";
const boolOf = (e: unknown): boolean =>
    (e as EventEnvelope<"change"> | undefined)?.data?.checked === true;

function toggleTask(id: number, done: boolean) {
    tasks.value = tasks.value.map((t) => (t.id === id ? { ...t, done } : t));
}
function removeTask(id: number) {
    tasks.value = tasks.value.filter((t) => t.id !== id);
}

export const routes = defineRoutes([
    { path: "/", redirect: "/pending" },
    { path: "/pending", shell: "main", component: async () => ({ default: pendingScreen }) },
    { path: "/done", shell: "main", component: async () => ({ default: doneScreen }) },
    {
        path: "/task/:id",
        shell: "main",
        parent: "/pending",
        component: async () => ({ default: taskScreen }),
    },
]);

export const shells = defineShells([
    {
        id: "main",
        kind: "tabs",
        tabs: [
            { id: "pending", label: "Pendientes", icon: "home" },
            { id: "done", label: "Hechas", icon: "sent" },
        ],
    },
]);

function taskRow(ctx: ScreenCtx, t: Task) {
    return ui`
        <row style=${{ gap: 8, padding: 10, alignItems: "center" }}>
            <switch checked=${t.done} @change=${(e: unknown) => toggleTask(t.id, boolOf(e))}/>
            <text style=${{ flexGrow: 1, flexShrink: 1 }}>${t.title}</text>
            <button @press=${() => void ctx.router.push("/task/" + t.id)}>
                <text>→</text>
            </button>
        </row>
    `;
}

function pendingScreen(ctx: ScreenCtx) {
    const input = signal("");
    const pending = computed(() => tasks.value.filter((t) => !t.done));
    const add = () => {
        const title = input.value.trim();
        if (!title) return;
        tasks.value = [...tasks.value, { id: nextId++, title, done: false }];
        input.value = "";
    };

    return ui`
        <column id="root" style=${{ gap: 10, padding: 16 }}>
            <text as="h1">Tareas</text>
            <row style=${{ gap: 8 }}>
                <text-input placeholder="Nueva tarea…"
                            @input=${(e: unknown) => { input.value = textOf(e); }}/>
                <button @press=${add}><text>Añadir</text></button>
            </row>
            <scroll-view style=${{ flexGrow: 1 }}>
                ${repeat({
        items: pending,
        key: (t) => String(t.id),
        render: (t) => taskRow(ctx, t),
    })}
            </scroll-view>
        </column>
    `;
}

function doneScreen(_ctx: ScreenCtx) {
    const done = computed(() => tasks.value.filter((t) => t.done));
    return ui`
        <column id="root" style=${{ gap: 10, padding: 16 }}>
            <text as="h1">Hechas</text>
            <scroll-view style=${{ flexGrow: 1 }}>
                ${repeat({
        items: done,
        key: (t) => String(t.id),
        render: (t) => ui`
                        <row style=${{ gap: 8, padding: 10 }}>
                            <switch checked=${t.done}
                                    @change=${(e: unknown) => toggleTask(t.id, boolOf(e))}/>
                            <text style=${{ flexGrow: 1, flexShrink: 1 }}>${t.title}</text>
                        </row>
                    `,
    })}
            </scroll-view>
        </column>
    `;
}

function taskScreen(ctx: ScreenCtx) {
    const id = Number(ctx.params.id);
    const task = tasks.value.find((t) => t.id === id);
    const title = task?.title ?? `#${id}`;
    const goBack = () => void ctx.router.pop();
    const del = () => { removeTask(id); void ctx.router.pop(); };

    return ui`
        <column id="root" style=${{ gap: 12, padding: 16 }}>
            <text as="h1">${title}</text>
            <text>Tarea #${id}</text>
            <row style=${{ gap: 8 }}>
                <button @press=${del}><text>Eliminar</text></button>
                <button @press=${goBack}><text>← Volver</text></button>
            </row>
        </column>
    `;
}

export function createTasksApp() {
    const router = createRouter({ routes, shells });
    return { router, routes, shells, handlers: {} };
}
