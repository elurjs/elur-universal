// examples/vertical/app.ts — app vertical de validación (R7.5):
// gastos con listas keyed, formulario (IME real), navegación por
// stack + tabs, imágenes por categoría, plugin i18n nativo
// (moneda/fecha/plural por locale del host) y persistencia de estado
// ante process death (services.state → ElurStateModule). Cero ramas
// por plataforma — el mismo source corre en web y Android.

import { signal, computed } from "@elurjs/core/signals";
import { ui, repeat } from "../../src/ir/ui";
import { createRouter, defineRoutes, defineShells } from "../../src/router";
import type { ScreenCtx } from "../../src/router/screen-host";
import type { EventEnvelope } from "../../src/events";
import type { I18n } from "../../packages/i18n/src/index";
import type { KvStore } from "../../packages/kv/src/index";
import { locate } from "../../packages/location/src/index";
import type { ModuleEntry, ModuleHandle } from "../../src/native/module";

type Cat = "food" | "transport" | "other";
type Expense = { id: number; concept: string; cents: number; cat: Cat; ts: number };

const seedTs = 1727740800000;
const expenses = signal<Expense[]>([
    { id: 1, concept: "Supermercado", cents: 4325, cat: "food", ts: seedTs },
    { id: 2, concept: "Metro mensual", cents: 2180, cat: "transport", ts: seedTs - 86400000 },
    { id: 3, concept: "Café", cents: 165, cat: "food", ts: seedTs - 3600000 },
    { id: 4, concept: "Taxi aeropuerto", cents: 3200, cat: "transport", ts: seedTs - 7200000 },
]);
let nextId = 5;

/** Servicio i18n publicado por el entry tras la negociación — null
 *  renderiza con las keys (el primer frame no espera al handshake). */
export const i18nSlot = signal<I18n | null>(null);

/** Store nativo del módulo kv (hostObject real, ADR-0079) — null =
 *  capacidad ausente: la app persiste solo en nav-snapshot. */
export const kvSlot = signal<KvStore | null>(null);
export const kvLastChange = signal<string>("—");

/** Entry del módulo location (permiso SO real, ADR-0076 §8) — el
 *  composition root lo publica; la app solo invoca `locate`. */
export const locationSlot = signal<ModuleEntry | ModuleHandle | null>(null);
export const geoResult = signal<string>("—");

/** Dispara una lectura; el resultado (fix | denied | unavailable) es
 *  evidencia visible en Totales. */
export async function runLocate() {
    geoResult.value = "…";
    const r = await locate(locationSlot.value);
    geoResult.value = r === null ? "sin módulo"
        : typeof r === "string" ? r
            : `${r.lat.toFixed(4)},${r.lng.toFixed(4)}${r.accuracy != null ? ` ±${Math.round(r.accuracy)}m` : ""}`;
}

/** Write-through al store — fire-and-forget; el módulo es opcional. */
function emitExpenses(next: Expense[]) {
    expenses.value = next;
    const s = kvSlot.value;
    if (s) void s.set("expenses", JSON.stringify(next)).catch(() => { });
}

/** Hidratación + suscripción `changed` — el entry la invoca tras
 *  crear el host object; false → la app queda con la semilla. */
export async function hydrateExpensesFromKv(store: KvStore): Promise<boolean> {
    store.onChanged((ev) => { kvLastChange.value = String(ev.key ?? "?"); });
    try {
        const raw = await store.get("expenses");
        if (raw === null) return false;
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return false;
        expenses.value = parsed as Expense[];
        nextId = expenses.value.reduce((m, e) => Math.max(m, e.id), 0) + 1;
        return true;
    } catch {
        return false;
    }
}

/** Puente de persistencia (services.state del entry): JSON-serializable. */
export const stateBridge = {
    save: (): unknown => expenses.value,
    restore: (s: unknown) => {
        if (Array.isArray(s)) {
            expenses.value = s as Expense[];
            nextId = expenses.value.reduce((m, e) => Math.max(m, e.id), 0) + 1;
        }
    },
};

export const MESSAGES = {
    "en-US": {
        title: "Expenses",
        stats: "Totals",
        add: "Add",
        conceptPh: "Concept…",
        amountPh: "Amount €",
        total: "Total",
        count: "{n, plural, one{# expense} other{# expenses}}",
        delete: "Delete",
        back: "← Back",
        food: "Food",
        transport: "Transport",
        other: "Other",
    },
    "es-ES": {
        title: "Gastos",
        stats: "Totales",
        add: "Añadir",
        conceptPh: "Concepto…",
        amountPh: "Importe €",
        total: "Total",
        count: "{n, plural, one{# gasto} other{# gastos}}",
        delete: "Eliminar",
        back: "← Volver",
        food: "Comida",
        transport: "Transporte",
        other: "Otros",
    },
};

const t = (key: string, params?: Record<string, unknown>) =>
    i18nSlot.value?.t(key, params) ?? MESSAGES["en-US"][key as never] ?? key;
const money = (cents: number) =>
    i18nSlot.value?.number(cents / 100, { style: "currency", currency: "EUR" })
    ?? `${(cents / 100).toFixed(2)} €`;
const longDate = (ms: number) =>
    i18nSlot.value?.date(ms, { dateStyle: "long" })
    ?? new Date(ms).toISOString().slice(0, 10);

// Pixel PNG por categoría — data URI, mismo path en web y Android.
const CAT_IMG: Record<Cat, string> = {
    food: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    transport: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjA6sAAAAABJRU5ErkJggg==",
    other: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNsaGj4DwAFhAJ/2e3ExQAAAABJRU5ErkJggg==",
};

const textOf = (e: unknown): string =>
    (e as EventEnvelope<"input"> | undefined)?.data?.text ?? "";

export const routes = defineRoutes([
    { path: "/", redirect: "/list" },
    { path: "/list", shell: "main", component: async () => ({ default: listScreen }) },
    { path: "/stats", shell: "main", component: async () => ({ default: statsScreen }) },
    {
        path: "/expense/:id",
        shell: "main",
        parent: "/list",
        component: async () => ({ default: expenseScreen }),
    },
]);

export const shells = defineShells([
    {
        id: "main",
        kind: "tabs",
        tabs: [
            { id: "list", label: "Lista", icon: "home" },
            { id: "stats", label: "Totales", icon: "sent" },
        ],
    },
]);

function expenseRow(ctx: ScreenCtx, e: Expense) {
    return ui`
        <row style=${{ gap: 10, padding: 10, alignItems: "center" }}>
            <image src=${CAT_IMG[e.cat]} style=${{ width: 40, height: 40 }} />
            <column style=${{ flexGrow: 1, flexShrink: 1 }}>
                <text>${e.concept}</text>
                <text>${computed(() => longDate(e.ts))}</text>
            </column>
            <text>${computed(() => money(e.cents))}</text>
            <button @press=${() => void ctx.router.push("/expense/" + e.id)}
                    label=${"expense-" + e.id}><text>→</text></button>
        </row>
    `;
}

function listScreen(ctx: ScreenCtx) {
    const concept = signal("");
    const amount = signal("");
    const cat = signal<Cat>("food");
    const add = () => {
        const c = concept.value.trim();
        const cents = Math.round(parseFloat(amount.value.replace(",", ".")) * 100);
        if (!c || !(cents > 0)) return;
        emitExpenses([...expenses.value, {
            id: nextId++, concept: c, cents, cat: cat.value, ts: Date.now(),
        }]);
        concept.value = "";
        amount.value = "";
    };
    void ctx;
    return ui`
        <column id="root" style=${{ gap: 10, padding: 16 }}>
            <text as="h1">${computed(() => t("title"))}</text>
            <text>${computed(() => t("count", { n: expenses.value.length }))}</text>
            <row style=${{ gap: 8 }}>
                <text-input placeholder=${computed(() => t("conceptPh"))}
                            @input=${(e: unknown) => { concept.value = textOf(e); }}/>
                <text-input placeholder=${computed(() => t("amountPh"))}
                            keyboard="decimal"
                            @input=${(e: unknown) => { amount.value = textOf(e); }}/>
                <button @press=${add} label="add-expense">
                    <text>${computed(() => t("add"))}</text>
                </button>
            </row>
            <row style=${{ gap: 8 }}>
                <button @press=${() => { cat.value = "food"; }}><text>${computed(() => t("food"))}</text></button>
                <button @press=${() => { cat.value = "transport"; }}><text>${computed(() => t("transport"))}</text></button>
                <button @press=${() => { cat.value = "other"; }}><text>${computed(() => t("other"))}</text></button>
            </row>
            <scroll-view style=${{ flexGrow: 1 }}>
                ${repeat({
        items: expenses,
        key: (e) => String(e.id),
        render: (e) => expenseRow(ctx, e),
    })}
            </scroll-view>
        </column>
    `;
}

function statsScreen(_ctx: ScreenCtx) {
    const total = computed(() => expenses.value.reduce((s, e) => s + e.cents, 0));
    const byCat = (c: Cat) =>
        computed(() =>
            money(expenses.value.filter((e) => e.cat === c).reduce((s, e) => s + e.cents, 0)));
    return ui`
        <column id="root" style=${{ gap: 10, padding: 16 }}>
            <text as="h1">${computed(() => t("stats"))}</text>
            <text>${computed(() => `${t("total")}: ${money(total.value)}`)}</text>
            <text>${computed(() => `${t("food")}: ${byCat("food").value}`)}</text>
            <text>${computed(() => `${t("transport")}: ${byCat("transport").value}`)}</text>
            <text>${computed(() => `${t("other")}: ${byCat("other").value}`)}</text>
            <text>${computed(() =>
        `store: ${kvSlot.value?.backend ?? "memoria"} · last: ${kvLastChange.value}`)}
            </text>
            <row style=${{ gap: 8 }}>
                <button @press=${() => void runLocate()} label="locate">
                    <text>locate</text>
                </button>
                <text>${computed(() => `geo: ${geoResult.value}`)}</text>
            </row>
        </column>
    `;
}

function expenseScreen(ctx: ScreenCtx) {
    const id = Number(ctx.params.id);
    const e = expenses.value.find((x) => x.id === id);
    const goBack = () => void ctx.router.pop();
    const del = () => {
        emitExpenses(expenses.value.filter((x) => x.id !== id));
        void ctx.router.pop();
    };
    const concept = e?.concept ?? `#${id}`;
    return ui`
        <column id="root" style=${{ gap: 12, padding: 16 }}>
            <text as="h1">${concept}</text>
            ${e ? ui`
                <image src=${CAT_IMG[e.cat]} style=${{ width: 96, height: 96 }} />
                <text>${computed(() => money(e.cents))}</text>
                <text>${computed(() => t(e.cat))}</text>
                <text>${computed(() => longDate(e.ts))}</text>` : ui`<text>?</text>`}
            <row style=${{ gap: 8 }}>
                ${e ? ui`<button @press=${del}><text>${computed(() => t("delete"))}</text></button>` : ui`<text />`}
                <button @press=${goBack}><text>${computed(() => t("back"))}</text></button>
            </row>
        </column>
    `;
}

export function createVerticalApp() {
    const router = createRouter({ routes, shells });
    return { router, routes, shells, handlers: {} };
}
