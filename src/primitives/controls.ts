// src/primitives/controls.ts — P1.3 fase 2 (ADR-0205).
//
// Controles headless sobre el vocabulario IR existente: estado +
// prop-getters + un `render()` funcional por defecto. DOM-free, sin
// opcodes nuevos y reutilizables desde `ui`, SDUI y A2UI.
//
//   const qty = createNumberInput({ min: 1, max: 9 });
//   return qty.render();
//   // o composición propia:
//   const p = qty.inputProps();

import { computed, signal, type Signal } from "@elurjs/core/signals";
import { ui, type UIResult } from "../ir/ui";

export interface NumberInputOptions {
    value?: Signal<number>;
    min?: number;
    max?: number;
    step?: number;
    /** Decimales visibles; default 0. */
    precision?: number;
    /** Formato visible; default respeta `precision`. */
    format?: (value: number) => string;
    /** Etiqueta accesible del grupo/control. */
    label?: string;
}

export interface NumberInputController {
    readonly value: Signal<number>;
    readonly min: number;
    readonly max: number;
    readonly step: number;
    set(value: number): void;
    increment(): void;
    decrement(): void;
    inputProps(): {
        role: "spinbutton";
        valueMin: number | null;
        valueMax: number | null;
        valueNow: number;
        valueText: string;
        onInput: (e?: unknown) => void;
    };
    render(): UIResult;
}

/** Stepper numérico con clamp, paso y semántica `spinbutton`. */
export function createNumberInput(
    opts: NumberInputOptions = {},
): NumberInputController {
    const min = opts.min ?? Number.NEGATIVE_INFINITY;
    const max = opts.max ?? Number.POSITIVE_INFINITY;
    const step = opts.step ?? 1;
    const precision = Math.max(0, opts.precision ?? 0);
    const initial = Number.isFinite(min) ? min : 0;
    const value = opts.value ?? signal(
        Math.min(max, Math.max(min, initial)),
    );
    const format = opts.format ??
        ((n: number) => n.toFixed(precision));
    const set = (n: number): void => {
        if (!Number.isFinite(n)) return;
        const clamped = Math.min(max, Math.max(min, n));
        value.value = Number(clamped.toFixed(precision));
    };
    const increment = (): void => { set(value.value + step); };
    const decrement = (): void => { set(value.value - step); };
    const onInput = (e?: unknown): void => {
        const env = e as
            | { origin?: string; data?: { text?: string } }
            | undefined;
        // Android reporta también la escritura programática del binding;
        // no debe re-entrar como edición del usuario.
        if (env?.origin === "program") return;
        const text = env?.data?.text ?? "";
        const parsed = Number(text.replace(",", "."));
        if (Number.isFinite(parsed)) set(parsed);
    };
    return {
        value,
        min,
        max,
        step,
        set,
        increment,
        decrement,
        inputProps() {
            return {
                role: "spinbutton",
                valueMin: Number.isFinite(min) ? min : null,
                valueMax: Number.isFinite(max) ? max : null,
                valueNow: value.value,
                valueText: format(value.value),
                onInput,
            };
        },
        render(): UIResult {
            return ui`
                <row role="group" label=${opts.label ?? "Cantidad"}
                    style=${{ gap: 4, alignItems: "center" }}>
                    <button role="button" label="Disminuir" @press=${decrement}
                        style=${{ padding: 8 }}>
                        <text>−</text>
                    </button>
                    <text-input
                        value=${computed(() => format(value.value))}
                        keyboard="number"
                        @input=${onInput}
                        role="spinbutton"
                        valueMin=${Number.isFinite(min) ? min : null}
                        valueMax=${Number.isFinite(max) ? max : null}
                        valueNow=${computed(() => value.value)}
                        valueText=${computed(() => format(value.value))}
                        style=${{ width: 80, textAlign: "center" }}
                    />
                    <button role="button" label="Aumentar" @press=${increment}
                        style=${{ padding: 8 }}>
                        <text>+</text>
                    </button>
                </row>
            `;
        },
    };
}

export interface RatingGroupOptions {
    max?: number;
    value?: Signal<number>;
    /** Etiqueta accesible de cada punto (1..max). */
    labels?: string[];
    /** Volver a pulsar el valor actual lo deja en 0. */
    allowClear?: boolean;
    label?: string;
}

export interface RatingGroupController {
    readonly value: Signal<number>;
    readonly max: number;
    set(value: number): void;
    clear(): void;
    itemProps(value: number): {
        role: "radio";
        label: string;
        checked: boolean;
        onPress: () => void;
    };
    render(): UIResult;
}

/** Valoración por puntos con `radiogroup`/`radio` y estado `checked`. */
export function createRatingGroup(
    opts: RatingGroupOptions = {},
): RatingGroupController {
    const max = Math.max(1, Math.floor(opts.max ?? 5));
    const value = opts.value ?? signal(0);
    const set = (n: number): void => {
        const next = Math.max(0, Math.min(max, Math.round(n)));
        value.value = opts.allowClear && value.value === next ? 0 : next;
    };
    const clear = (): void => { value.value = 0; };
    const labelFor = (n: number): string =>
        opts.labels?.[n - 1] ?? `${n} de ${max}`;
    return {
        value,
        max,
        set,
        clear,
        itemProps(n: number) {
            return {
                role: "radio",
                label: labelFor(n),
                checked: value.value === n,
                onPress: () => set(n),
            };
        },
        render(): UIResult {
            return ui`
                <row role="radiogroup" label=${opts.label ?? "Valoración"}
                    style=${{ gap: 4, alignItems: "center" }}>
                    ${Array.from({ length: max }, (_, i) => {
                        const n = i + 1;
                        return ui`
                            <button role="radio" label=${labelFor(n)}
                                checked=${computed(() => value.value === n)}
                                @press=${() => set(n)}
                                style=${{ padding: 6 }}>
                                <text>${computed(() =>
                                    value.value >= n ? "★" : "☆")}</text>
                            </button>
                        `;
                    })}
                </row>
            `;
        },
    };
}

export interface SegmentItem {
    id: string;
    label: string;
}

export interface SegmentedControlOptions {
    items: SegmentItem[];
    value?: Signal<string>;
    label?: string;
}

export interface SegmentedControlController {
    readonly value: Signal<string>;
    readonly items: readonly SegmentItem[];
    select(id: string): void;
    segmentProps(id: string): {
        role: "radio";
        label: string;
        checked: boolean;
        onPress: () => void;
    };
    render(): UIResult;
}

/** Selección única entre pocos segmentos visibles (radiogroup). */
export function createSegmentedControl(
    opts: SegmentedControlOptions,
): SegmentedControlController {
    const items = opts.items;
    const value = opts.value ?? signal(items[0]?.id ?? "");
    const select = (id: string): void => { value.value = id; };
    const labelOf = (id: string): string =>
        items.find((it) => it.id === id)?.label ?? id;
    return {
        value,
        items,
        select,
        segmentProps(id: string) {
            return {
                role: "radio",
                label: labelOf(id),
                checked: value.value === id,
                onPress: () => select(id),
            };
        },
        render(): UIResult {
            return ui`
                <row role="radiogroup" label=${opts.label ?? "Vista"}
                    style=${{ gap: 2, padding: 2 }}>
                    ${items.map((it) => ui`
                        <button role="radio" label=${it.label}
                            checked=${computed(() => value.value === it.id)}
                            @press=${() => select(it.id)}
                            style=${{ padding: 8 }}>
                            <text>${it.label}</text>
                        </button>
                    `)}
                </row>
            `;
        },
    };
}

export interface StepItem {
    id: string;
    label: string;
    description?: string;
}

export interface StepsOptions {
    steps: StepItem[];
    index?: Signal<number>;
    label?: string;
}

export interface StepsController {
    readonly index: Signal<number>;
    readonly steps: readonly StepItem[];
    readonly status: Signal<string>;
    goTo(index: number): void;
    next(): void;
    previous(): void;
    stepProps(id: string): {
        role: "button";
        label: string;
        selected: boolean;
        onPress: () => void;
    };
    render(): UIResult;
}

/** Asistente por pasos: índice acotado, navegación y estado `selected`. */
export function createSteps(opts: StepsOptions): StepsController {
    const steps = opts.steps;
    const index = opts.index ?? signal(0);
    const count = steps.length;
    const goTo = (i: number): void => {
        index.value = Math.max(0, Math.min(Math.max(0, count - 1), i));
    };
    const next = (): void => { goTo(index.value + 1); };
    const previous = (): void => { goTo(index.value - 1); };
    const status = computed(() =>
        count === 0
            ? "Sin pasos"
            : `Paso ${Math.min(index.value + 1, count)} de ${count}`);
    return {
        index,
        steps,
        status,
        goTo,
        next,
        previous,
        stepProps(id: string) {
            const i = steps.findIndex((s) => s.id === id);
            return {
                role: "button",
                label: steps[i]?.label ?? id,
                selected: i === index.value,
                onPress: () => goTo(i),
            };
        },
        render(): UIResult {
            return ui`
                <column role="group" label=${status}
                    style=${{ gap: 6 }}>
                    ${steps.map((s, i) => ui`
                        <column>
                            <button role="button" label=${s.label}
                                selected=${computed(() =>
                                    index.value === i)}
                                @press=${() => goTo(i)}
                                style=${{ padding: 10 }}>
                                <text>${`${i + 1}. ${s.label}`}</text>
                            </button>
                            ${s.description
                                ? ui`<text style=${{ fontSize: 12 }}>${s.description}</text>`
                                : ui`<text></text>`}
                        </column>
                    `)}
                </column>
            `;
        },
    };
}

export interface TooltipOptions {
    content: string;
    label?: string;
    open?: Signal<boolean>;
    placement?: "top" | "bottom";
}

export interface TooltipController {
    readonly open: Signal<boolean>;
    show(): void;
    hide(): void;
    toggle(): void;
    triggerProps(): {
        hint: string;
        onPointer: (e?: unknown) => void;
        onFocus: () => void;
        onBlur: () => void;
    };
    tooltipProps(): {
        role: "tooltip";
        hidden: boolean;
    };
    render(): UIResult;
}

/** Tooltip para hover/focus/touch. El texto también viaja como `hint`
 *  (aria-description / hintText / description GTK) para lectores. */
export function createTooltip(opts: TooltipOptions): TooltipController {
    const open = opts.open ?? signal(false);
    const show = (): void => { open.value = true; };
    const hide = (): void => { open.value = false; };
    const toggle = (): void => { open.value = !open.value; };
    const onPointer = (e?: unknown): void => {
        const phase = (e as { data?: { phase?: string } } | undefined)
            ?.data?.phase;
        if (phase === "enter") show();
        else if (phase === "leave") hide();
    };
    return {
        open,
        show,
        hide,
        toggle,
        triggerProps() {
            return {
                hint: opts.content,
                onPointer,
                onFocus: show,
                onBlur: hide,
            };
        },
        tooltipProps() {
            return { role: "tooltip", hidden: !open.value };
        },
        render(): UIResult {
            const placement = opts.placement ?? "bottom";
            const trigger = ui`
                <button role="button" label=${opts.label ?? "Más información"}
                    hint=${opts.content}
                    @pointer=${onPointer}
                    @focus=${show}
                    @blur=${hide}
                    @longPress=${toggle}
                    style=${{ padding: 8 }}>
                    <text>?</text>
                </button>
            `;
            const tip = ui`
                <text role="tooltip" style=${{
                    display: computed(() => open.value ? "flex" : "none"),
                    padding: 6,
                    backgroundColor: "#333333",
                    color: "#ffffff",
                }}>${opts.content}</text>
            `;
            return ui`
                <column style=${{ gap: 4, alignItems: "flex-start" }}>
                    ${placement === "top"
                        ? ui`${tip}${trigger}`
                        : ui`${trigger}${tip}`}
                </column>
            `;
        },
    };
}

export interface PopoverOptions {
    label: string;
    content: () => UIResult;
    open?: Signal<boolean>;
    /** Etiqueta accesible del panel. */
    contentLabel?: string;
}

export interface PopoverController {
    readonly open: Signal<boolean>;
    show(): void;
    hide(): void;
    toggle(): void;
    triggerProps(): {
        role: "button";
        label: string;
        expanded: boolean;
        onPress: () => void;
    };
    contentProps(): {
        role: "dialog";
        hidden: boolean;
        label: string;
    };
    render(): UIResult;
}

/** Popover en flujo: trigger + panel `dialog`; el posicionamiento
 *  flotante pertenece a la capa de overlays (ADR-0200). */
export function createPopover(opts: PopoverOptions): PopoverController {
    const open = opts.open ?? signal(false);
    const show = (): void => { open.value = true; };
    const hide = (): void => { open.value = false; };
    const toggle = (): void => { open.value = !open.value; };
    return {
        open,
        show,
        hide,
        toggle,
        triggerProps() {
            return {
                role: "button",
                label: opts.label,
                expanded: open.value,
                onPress: toggle,
            };
        },
        contentProps() {
            return {
                role: "dialog",
                hidden: !open.value,
                label: opts.contentLabel ?? opts.label,
            };
        },
        render(): UIResult {
            return ui`
                <column style=${{ gap: 4, alignItems: "flex-start" }}>
                    <button role="button" label=${opts.label}
                        expanded=${computed(() => open.value)}
                        @press=${toggle}
                        style=${{ padding: 10 }}>
                        <text>${opts.label}</text>
                    </button>
                    <column role="dialog"
                        label=${opts.contentLabel ?? opts.label}
                        style=${{
                            display: computed(() =>
                                open.value ? "flex" : "none"),
                            padding: 10,
                            gap: 6,
                        }}>
                        ${opts.content()}
                    </column>
                </column>
            `;
        },
    };
}

export interface ComboboxItem {
    id: string;
    label: string;
}

export interface ComboboxOptions {
    items: ComboboxItem[];
    value?: Signal<string | null>;
    open?: Signal<boolean>;
    query?: Signal<string>;
    /** Opción resaltada por teclado (id); default primera coincidencia. */
    active?: Signal<string | null>;
    label?: string;
    placeholder?: string;
    /** Filtro por defecto: substring case-insensitive del label. */
    filter?: (item: ComboboxItem, query: string) => boolean;
}

export interface ComboboxController {
    readonly value: Signal<string | null>;
    readonly open: Signal<boolean>;
    readonly query: Signal<string>;
    readonly active: Signal<string | null>;
    filtered(): ComboboxItem[];
    openList(): void;
    close(): void;
    toggle(): void;
    setQuery(text: string): void;
    select(id: string): void;
    moveActive(delta: number): void;
    inputProps(): {
        role: "combobox";
        label: string;
        value: string;
        expanded: boolean;
        onInput: (e?: unknown) => void;
        onKey: (e?: unknown) => void;
        onSubmit: () => void;
    };
    optionProps(id: string): {
        role: "option";
        label: string;
        selected: boolean;
        /** Opción activa por teclado — equivalente de
         *  `aria-activedescendant` dentro del vocabulario semántico
         *  cerrado (SEMANTICS_VERSION 3): el input retiene el foco real
         *  y la opción activa se anuncia `focused`. */
        focused: boolean;
        onPress: () => void;
    };
    render(): UIResult;
}

/** Combobox con búsqueda, teclado (↑/↓/Enter/Escape) y listbox. Sin
 *  posicionamiento flotante: el panel vive en flujo. */
export function createCombobox(opts: ComboboxOptions): ComboboxController {
    const value = opts.value ?? signal<string | null>(null);
    const open = opts.open ?? signal(false);
    const query = opts.query ?? signal("");
    const active = opts.active ?? signal<string | null>(null);
    const filtered = (): ComboboxItem[] => {
        const q = query.value.trim().toLowerCase();
        if (!q) return opts.items.slice();
        const match = opts.filter ??
            ((it, text) => it.label.toLowerCase().includes(text));
        return opts.items.filter((it) => match(it, q));
    };
    const labelOf = (id: string | null): string =>
        opts.items.find((it) => it.id === id)?.label ?? "";
    const visibleQuery = (): string =>
        open.value ? query.value : labelOf(value.value);
    const openList = (): void => {
        open.value = true;
        query.value = "";
        active.value = filtered()[0]?.id ?? null;
    };
    const close = (): void => {
        open.value = false;
        query.value = "";
        active.value = null;
    };
    const toggle = (): void => {
        if (open.value) close();
        else openList();
    };
    const setQuery = (text: string): void => {
        open.value = true;
        query.value = text;
        active.value = filtered()[0]?.id ?? null;
    };
    const select = (id: string): void => {
        value.value = id;
        open.value = false;
        query.value = "";
        active.value = null;
    };
    const moveActive = (delta: number): void => {
        const list = filtered();
        if (!list.length) return;
        const cur = list.findIndex((it) => it.id === active.value);
        const next = cur < 0
            ? (delta > 0 ? 0 : list.length - 1)
            : (cur + delta + list.length) % list.length;
        active.value = list[next].id;
    };
    const onInput = (e?: unknown): void => {
        const env = e as
            | { origin?: string; data?: { text?: string } }
            | undefined;
        // El binding `value` escribe el label al seleccionar; en Android
        // eso emite un input origin=program que reabriría el listbox.
        if (env?.origin === "program") return;
        setQuery(env?.data?.text ?? "");
    };
    const onKey = (e?: unknown): void => {
        const key = (e as { data?: { key?: string } } | undefined)
            ?.data?.key;
        if (key === "ArrowDown") {
            if (!open.value) openList();
            else moveActive(1);
        } else if (key === "ArrowUp") {
            if (!open.value) openList();
            else moveActive(-1);
        } else if (key === "Enter") {
            if (active.value) select(active.value);
            else if (!open.value) openList();
        } else if (key === "Escape") {
            close();
        }
    };
    const onSubmit = (): void => {
        if (active.value) select(active.value);
        else if (!open.value) openList();
    };
    return {
        value,
        open,
        query,
        active,
        filtered,
        openList,
        close,
        toggle,
        setQuery,
        select,
        moveActive,
        inputProps() {
            return {
                role: "combobox",
                label: opts.label ?? "Buscar",
                value: visibleQuery(),
                expanded: open.value,
                onInput,
                onKey,
                onSubmit,
            };
        },
        optionProps(id: string) {
            return {
                role: "option",
                label: labelOf(id),
                selected: value.value === id,
                focused: active.value === id,
                onPress: () => select(id),
            };
        },
        render(): UIResult {
            const matches = (it: ComboboxItem): boolean => {
                const q = query.value.trim().toLowerCase();
                if (!open.value || !q) return true;
                const match = opts.filter ??
                    ((item, text) =>
                        item.label.toLowerCase().includes(text));
                return match(it, q);
            };
            return ui`
                <column style=${{ gap: 4 }}>
                    <text-input role="combobox"
                        label=${opts.label ?? "Buscar"}
                        placeholder=${opts.placeholder ?? "Buscar…"}
                        value=${computed(visibleQuery)}
                        expanded=${computed(() => open.value)}
                        @input=${onInput}
                        @key=${onKey}
                        @submit=${onSubmit}
                        style=${{ height: 40 }} />
                    <column role="listbox"
                        label=${opts.label ?? "Opciones"}
                        style=${{
                            display: computed(() =>
                                open.value ? "flex" : "none"),
                            gap: 2,
                        }}>
                        ${opts.items.map((it) => ui`
                            <button role="option" label=${it.label}
                                selected=${computed(() =>
                                    value.value === it.id)}
                                focused=${computed(() =>
                                    active.value === it.id)}
                                @press=${() => select(it.id)}
                                style=${{
                                    display: computed(() =>
                                        matches(it) ? "flex" : "none"),
                                    padding: 8,
                                    backgroundColor: computed(() =>
                                        active.value === it.id
                                            ? "#e8eef7"
                                            : "transparent"),
                                }}>
                                <text>${it.label}</text>
                            </button>
                        `)}
                    </column>
                </column>
            `;
        },
    };
}
