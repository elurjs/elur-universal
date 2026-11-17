// src/primitives/index.ts — primitivas headless universales (ADR-0203).
//
// DOM-free: state + prop-getters + un render por defecto sobre el
// vocabulario IR existente (role/selected/expanded/display/events).
// Sirven igual en código `ui`, SDUI y A2UI; no añaden opcodes.
//
//   const tabs = createTabs({ items: [...] });
//   return tabs.render();          // markup funcional por defecto
//   // o composición propia:
//   const p = tabs.tabProps("home"); // { role, selected, onPress }

import { computed, signal, type Signal } from "@elurjs/core/signals";
import { ui, type UIResult } from "../ir/ui";
import { createNodeRef } from "../runtime/environment";

// ADR-0205 — controles de P1.3 fase 2.
export * from "./controls";

// ADR-0210 — navegación de P1.3 fase 3.
export * from "./navigation";

export interface TabsItem {
    id: string;
    label: string;
    content?: () => UIResult;
}

export interface TabsOptions {
    items: TabsItem[];
    value?: Signal<string>;
}

export interface TabsController {
    readonly value: Signal<string>;
    readonly items: readonly TabsItem[];
    select(id: string): void;
    tabProps(id: string): {
        role: "tab";
        selected: boolean;
        onPress: () => void;
        onKey: (e?: unknown) => void;
    };
    panelProps(id: string): {
        role: "tabpanel";
        hidden: boolean;
    };
    render(): UIResult;
}

/** Tabs con selección única. `role=tablist/tab/tabpanel`, `selected`,
 *  teclado (`ArrowLeft`/`ArrowRight`/`Home`/`End`) y `display` reactivos. */
export function createTabs(opts: TabsOptions): TabsController {
    const items = opts.items;
    const value = opts.value ?? signal(items[0]?.id ?? "");
    const select = (id: string): void => { value.value = id; };
    const onTabKey = (id: string) => (e?: unknown): void => {
        if (!items.length) return;
        const key = (e as { data?: { key?: string } } | undefined)?.data?.key;
        const idx = Math.max(0, items.findIndex((it) => it.id === id));
        if (key === "ArrowRight") {
            select(items[(idx + 1) % items.length].id);
        } else if (key === "ArrowLeft") {
            select(items[(idx - 1 + items.length) % items.length].id);
        } else if (key === "Home") {
            select(items[0].id);
        } else if (key === "End") {
            select(items[items.length - 1].id);
        }
    };
    return {
        value,
        items,
        select,
        tabProps(id) {
            return {
                role: "tab",
                selected: value.value === id,
                onPress: () => select(id),
                onKey: onTabKey(id),
            };
        },
        panelProps(id) {
            return {
                role: "tabpanel",
                hidden: value.value !== id,
            };
        },
        render(): UIResult {
            return ui`
                <column style=${{ gap: 8 }}>
                    <row role="tablist" style=${{ gap: 4 }}>
                        ${items.map((it) => ui`
                            <button
                                role="tab"
                                selected=${computed(() => value.value === it.id)}
                                @press=${() => select(it.id)}
                                @key=${onTabKey(it.id)}
                                style=${{ padding: 8 }}
                            >
                                <text>${it.label}</text>
                            </button>
                        `)}
                    </row>
                    ${items.map((it) => ui`
                        <column
                            role="tabpanel"
                            style=${{
                                display: computed(() =>
                                    value.value === it.id ? "flex" : "none"),
                            }}
                        >
                            ${it.content ? it.content() : ui`<text>${it.label}</text>`}
                        </column>
                    `)}
                </column>
            `;
        },
    };
}

export interface AccordionItem {
    id: string;
    label: string;
    content?: () => UIResult;
}

export interface AccordionOptions {
    items: AccordionItem[];
    /** Default false (una sola sección abierta). */
    multiple?: boolean;
    open?: Signal<string[]>;
}

export interface AccordionController {
    readonly open: Signal<string[]>;
    isOpen(id: string): boolean;
    toggle(id: string): void;
    triggerProps(id: string): {
        role: "button";
        expanded: boolean;
        onPress: () => void;
    };
    panelProps(id: string): {
        role: "region";
        hidden: boolean;
    };
    render(): UIResult;
}

/** Accordion con estado de secciones abiertas (una o varias). */
export function createAccordion(
    opts: AccordionOptions,
): AccordionController {
    const open = opts.open ?? signal<string[]>([]);
    const isOpen = (id: string): boolean => open.value.indexOf(id) >= 0;
    const toggle = (id: string): void => {
        const cur = open.value;
        if (cur.indexOf(id) >= 0) {
            open.value = cur.filter((x) => x !== id);
        } else {
            open.value = opts.multiple ? [...cur, id] : [id];
        }
    };
    return {
        open,
        isOpen,
        toggle,
        triggerProps(id) {
            return {
                role: "button",
                expanded: isOpen(id),
                onPress: () => toggle(id),
            };
        },
        panelProps(id) {
            return { role: "region", hidden: !isOpen(id) };
        },
        render(): UIResult {
            return ui`
                <column style=${{ gap: 4 }}>
                    ${opts.items.map((it) => ui`
                        <column>
                            <button
                                role="button"
                                expanded=${computed(() => isOpen(it.id))}
                                @press=${() => toggle(it.id)}
                                style=${{ padding: 10 }}
                            >
                                <text>${it.label}</text>
                            </button>
                            <column
                                role="region"
                                style=${{
                                    display: computed(() =>
                                        isOpen(it.id) ? "flex" : "none"),
                                    padding: 10,
                                }}
                            >
                                ${it.content ? it.content() : ui`<text>${it.label}</text>`}
                            </column>
                        </column>
                    `)}
                </column>
            `;
        },
    };
}

export interface SelectItem {
    id: string;
    label: string;
}

export interface SelectOptions {
    items: SelectItem[];
    value?: Signal<string | null>;
    open?: Signal<boolean>;
}

export interface SelectController {
    readonly value: Signal<string | null>;
    readonly open: Signal<boolean>;
    select(id: string): void;
    toggle(): void;
    close(): void;
    triggerProps(): {
        role: "combobox";
        expanded: boolean;
        onPress: () => void;
    };
    optionProps(id: string): {
        role: "option";
        selected: boolean;
        onPress: () => void;
    };
    render(): UIResult;
}

/** Select/listbox de una opción con estado open/value. */
export function createSelect(opts: SelectOptions): SelectController {
    const value = opts.value ?? signal<string | null>(null);
    const open = opts.open ?? signal(false);
    const select = (id: string): void => {
        value.value = id;
        open.value = false;
    };
    const toggle = (): void => { open.value = !open.value; };
    const close = (): void => { open.value = false; };
    const label = computed(() => {
        const cur = value.value;
        for (const it of opts.items) if (it.id === cur) return it.label;
        return "";
    });
    return {
        value,
        open,
        select,
        toggle,
        close,
        triggerProps() {
            return {
                role: "combobox",
                expanded: open.value,
                onPress: toggle,
            };
        },
        optionProps(id) {
            return {
                role: "option",
                selected: value.value === id,
                onPress: () => select(id),
            };
        },
        render(): UIResult {
            return ui`
                <column style=${{ gap: 4 }}>
                    <button
                        role="combobox"
                        expanded=${computed(() => open.value)}
                        @press=${toggle}
                        style=${{ padding: 10 }}
                    >
                        <text>${label}</text>
                    </button>
                    <column
                        role="listbox"
                        style=${{
                            display: computed(() =>
                                open.value ? "flex" : "none"),
                            gap: 2,
                        }}
                    >
                        ${opts.items.map((it) => ui`
                            <button
                                role="option"
                                selected=${computed(() =>
                                    value.value === it.id)}
                                @press=${() => select(it.id)}
                                style=${{ padding: 8 }}
                            >
                                <text>${it.label}</text>
                            </button>
                        `)}
                    </column>
                </column>
            `;
        },
    };
}

export interface PinInputOptions {
    length?: number;
    value?: Signal<string>;
    /** Caracteres permitidos; default dígitos. */
    pattern?: RegExp;
}

export interface PinInputController {
    readonly value: Signal<string>;
    readonly length: number;
    setDigit(index: number, char: string): void;
    setValue(text: string): void;
    clear(): void;
    focus(index: number): void;
    render(): UIResult;
}

/** PIN/OTP de cajas con auto-avance; usa `ref` (ADR-0202) para mover el
 *  foco y `text-input` `keyboard=number` en Android/web. */
export function createPinInput(opts: PinInputOptions = {}): PinInputController {
    const length = Math.max(1, opts.length ?? 6);
    const value = opts.value ?? signal("");
    const allow = opts.pattern ?? /[0-9]/;
    const refs = Array.from({ length }, () => createNodeRef());
    const digits = (): string[] => {
        const out: string[] = [];
        for (let i = 0; i < length; i++) out.push(value.value[i] ?? "");
        return out;
    };
    const setDigit = (index: number, char: string): void => {
        if (index < 0 || index >= length) return;
        const c = char.slice(-1);
        if (c && !allow.test(c)) return;
        const cur = digits();
        cur[index] = c;
        value.value = cur.join("").replace(/\s/g, "");
    };
    const setValue = (text: string): void => {
        let out = "";
        for (const ch of text) {
            if (out.length >= length) break;
            if (allow.test(ch)) out += ch;
        }
        value.value = out;
    };
    return {
        value,
        length,
        setDigit,
        setValue,
        clear(): void { value.value = ""; },
        focus(index: number): void {
            const r = refs[Math.max(0, Math.min(index, length - 1))];
            r?.focus();
        },
        render(): UIResult {
            return ui`
                <row style=${{ gap: 8 }}>
                    ${Array.from({ length }, (_, i) => ui`
                        <text-input
                            ref=${refs[i]}
                            value=${computed(() => digits()[i] ?? "")}
                            keyboard="number"
                            maxlength=${1}
                            @input=${(e: unknown) => {
                                const env = e as {
                                    origin?: string;
                                    data?: { text?: string; composing?: boolean };
                                } | undefined;
                                if (env?.origin === "program" || env?.data?.composing) return;
                                const text = env?.data?.text ?? "";
                                if (text.length > 1) {
                                    setValue(text);
                                    const nextIdx = Math.min(length - 1, value.value.length);
                                    refs[nextIdx]?.focus();
                                    return;
                                }
                                setDigit(i, text.slice(-1));
                                if (text && allow.test(text.slice(-1)) && i + 1 < length) {
                                    refs[i + 1]?.focus();
                                }
                            }}
                            style=${{ width: 44, textAlign: "center" }}
                        />
                    `)}
                </row>
            `;
        },
    };
}
