// src/primitives/navigation.ts — P1.3 fase 3 (ADR-0210).
//
// Menu, TreeView y Pagination headless: estado + prop-getters + render
// por defecto sobre roles/estados/eventos IR existentes. DOM-free.

import { computed, signal, type Signal } from "@elurjs/core/signals";
import { ui, type UIResult } from "../ir/ui";

export interface MenuItem {
    id: string;
    label: string;
    disabled?: boolean;
    /** Color de acción destructiva en el render por defecto. */
    danger?: boolean;
    onSelect?: () => void;
}

export interface MenuOptions {
    items: MenuItem[];
    open?: Signal<boolean>;
    label?: string;
    /** Cerrar al elegir; default true. */
    closeOnSelect?: boolean;
}

export interface MenuController {
    readonly open: Signal<boolean>;
    /** Item resaltado por teclado (no es selección persistente). */
    readonly active: Signal<string | null>;
    show(): void;
    hide(): void;
    toggle(): void;
    moveActive(delta: number): void;
    select(id: string): void;
    triggerProps(): {
        role: "button";
        label: string;
        expanded: boolean;
        onPress: () => void;
        onKey: (e?: unknown) => void;
    };
    menuProps(): {
        role: "menu";
        label: string;
        hidden: boolean;
    };
    itemProps(id: string): {
        role: "menuitem";
        label: string;
        selected: boolean;
        disabled: boolean;
        onPress: () => void;
    };
    render(): UIResult;
}

/** Menú de acciones con apertura, navegación por teclado y cierre. */
export function createMenu(opts: MenuOptions): MenuController {
    const open = opts.open ?? signal(false);
    const active = signal<string | null>(null);
    const enabled = (): MenuItem[] => opts.items.filter((it) => !it.disabled);
    const firstEnabled = (): string | null => enabled()[0]?.id ?? null;
    const show = (): void => {
        open.value = true;
        if (active.value === null) active.value = firstEnabled();
    };
    const hide = (): void => {
        open.value = false;
        active.value = null;
    };
    const toggle = (): void => {
        if (open.value) hide();
        else show();
    };
    const moveActive = (delta: number): void => {
        const list = enabled();
        if (list.length === 0) return;
        const cur = list.findIndex((it) => it.id === active.value);
        const next = cur < 0
            ? (delta > 0 ? 0 : list.length - 1)
            : (cur + delta + list.length) % list.length;
        active.value = list[next].id;
    };
    const select = (id: string): void => {
        const item = opts.items.find((it) => it.id === id);
        if (!item || item.disabled) return;
        active.value = id;
        item.onSelect?.();
        if (opts.closeOnSelect !== false) hide();
    };
    const onKey = (e?: unknown): void => {
        const key = (e as { data?: { key?: string } } | undefined)
            ?.data?.key;
        if (key === "ArrowDown") {
            if (!open.value) show();
            else moveActive(1);
        } else if (key === "ArrowUp") {
            if (!open.value) show();
            else moveActive(-1);
        } else if (key === "Enter") {
            if (active.value) select(active.value);
        } else if (key === "Escape") {
            hide();
        }
    };
    const label = opts.label ?? "Menú";
    return {
        open,
        active,
        show,
        hide,
        toggle,
        moveActive,
        select,
        triggerProps() {
            return {
                role: "button",
                label,
                expanded: open.value,
                onPress: toggle,
                onKey,
            };
        },
        menuProps() {
            return { role: "menu", label, hidden: !open.value };
        },
        itemProps(id: string) {
            const item = opts.items.find((it) => it.id === id);
            return {
                role: "menuitem",
                label: item?.label ?? id,
                selected: active.value === id,
                disabled: item?.disabled === true,
                onPress: () => select(id),
            };
        },
        render(): UIResult {
            return ui`
                <column style=${{ gap: 4, alignItems: "flex-start" }}>
                    <button role="button" label=${label}
                        expanded=${computed(() => open.value)}
                        @press=${toggle}
                        @key=${onKey}
                        style=${{ padding: 10 }}>
                        <text>${label}</text>
                    </button>
                    <column role="menu" label=${label}
                        style=${{
                            display: computed(() =>
                                open.value ? "flex" : "none"),
                            gap: 2,
                        }}>
                        ${opts.items.map((it) => ui`
                            <button role="menuitem" label=${it.label}
                                disabled=${it.disabled === true}
                                selected=${computed(() =>
                                    active.value === it.id)}
                                @press=${() => select(it.id)}
                                style=${{
                                    padding: 8,
                                    color: it.danger
                                        ? "#b00020" : undefined,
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

export interface TreeNode {
    id: string;
    label: string;
    disabled?: boolean;
    children?: TreeNode[];
}

export interface TreeViewOptions {
    nodes: TreeNode[];
    expanded?: Signal<string[]>;
    selected?: Signal<string | null>;
    label?: string;
}

export interface TreeViewController {
    readonly expanded: Signal<string[]>;
    readonly selected: Signal<string | null>;
    isExpanded(id: string): boolean;
    toggle(id: string): void;
    select(id: string): void;
    nodeProps(id: string): {
        role: "treeitem";
        label: string;
        expanded?: boolean;
        selected: boolean;
        disabled: boolean;
        onPress: () => void;
    };
    render(): UIResult;
}

/** Árbol expandible con selección única y roles `tree`/`treeitem`. */
export function createTreeView(opts: TreeViewOptions): TreeViewController {
    const expanded = opts.expanded ?? signal<string[]>([]);
    const selected = opts.selected ?? signal<string | null>(null);
    const find = (id: string): TreeNode | undefined => {
        const walk = (list: TreeNode[]): TreeNode | undefined => {
            for (const n of list) {
                if (n.id === id) return n;
                const hit = n.children ? walk(n.children) : undefined;
                if (hit) return hit;
            }
            return undefined;
        };
        return walk(opts.nodes);
    };
    const isExpanded = (id: string): boolean =>
        expanded.value.indexOf(id) >= 0;
    const toggle = (id: string): void => {
        const node = find(id);
        if (!node?.children?.length) return;
        const cur = expanded.value;
        expanded.value = cur.indexOf(id) >= 0
            ? cur.filter((x) => x !== id)
            : [...cur, id];
    };
    const select = (id: string): void => {
        if (find(id)?.disabled === true) return;
        selected.value = id;
    };
    const press = (node: TreeNode): (() => void) => () => {
        select(node.id);
        toggle(node.id);
    };
    const renderNode = (node: TreeNode, depth: number): UIResult => {
        const hasChildren = (node.children?.length ?? 0) > 0;
        return ui`
            <column>
                <button role="treeitem" label=${node.label}
                    expanded=${hasChildren
                        ? computed(() => isExpanded(node.id))
                        : null}
                    selected=${computed(() =>
                        selected.value === node.id)}
                    disabled=${node.disabled === true}
                    @press=${press(node)}
                    style=${{ padding: 6, paddingLeft: 6 + depth * 16 }}>
                    <text>${computed(() =>
                        `${hasChildren
                            ? (isExpanded(node.id) ? "▾ " : "▸ ")
                            : "• "}${node.label}`)}</text>
                </button>
                ${hasChildren
                    ? ui`<column style=${{
                        display: computed(() =>
                            isExpanded(node.id) ? "flex" : "none"),
                    }}>
                        ${node.children!.map((c) => renderNode(c, depth + 1))}
                    </column>`
                    : ui`<text></text>`}
            </column>
        `;
    };
    return {
        expanded,
        selected,
        isExpanded,
        toggle,
        select,
        nodeProps(id: string) {
            const node = find(id);
            const hasChildren = (node?.children?.length ?? 0) > 0;
            return {
                role: "treeitem",
                label: node?.label ?? id,
                ...(hasChildren
                    ? { expanded: isExpanded(id) }
                    : {}),
                selected: selected.value === id,
                disabled: node?.disabled === true,
                onPress: () => {
                    if (node) {
                        select(id);
                        toggle(id);
                    }
                },
            };
        },
        render(): UIResult {
            return ui`
                <column role="tree" label=${opts.label ?? "Árbol"}
                    style=${{ gap: 2 }}>
                    ${opts.nodes.map((n) => renderNode(n, 0))}
                </column>
            `;
        },
    };
}

export interface PaginationOptions {
    /** Página actual, 1-based. */
    page?: Signal<number>;
    pageCount?: number | Signal<number>;
    /** Botones numéricos visibles; default 5. */
    windowSize?: number;
    label?: string;
}

export interface PaginationController {
    readonly page: Signal<number>;
    readonly pageCount: Signal<number>;
    goTo(page: number): void;
    next(): void;
    previous(): void;
    pageNumbers(): number[];
    pageProps(n: number): {
        role: "button";
        label: string;
        selected: boolean;
        onPress: () => void;
    };
    render(): UIResult;
}

function pageWindow(current: number, count: number, size: number): number[] {
    if (count <= 0) return [];
    const n = Math.max(1, Math.min(size, count));
    const cur = Math.max(1, Math.min(current, count));
    let start = Math.max(1, cur - Math.floor(n / 2));
    let end = start + n - 1;
    if (end > count) {
        end = count;
        start = Math.max(1, end - n + 1);
    }
    return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}

/** Paginador 1-based con ventana de botones y navegación anterior/siguiente. */
export function createPagination(
    opts: PaginationOptions = {},
): PaginationController {
    const page = opts.page ?? signal(1);
    const pageCount = typeof opts.pageCount === "number"
        ? signal(Math.max(0, Math.floor(opts.pageCount)))
        : opts.pageCount ?? signal(1);
    const windowSize = Math.max(1, Math.floor(opts.windowSize ?? 5));
    const goTo = (n: number): void => {
        const total = Math.max(0, pageCount.value);
        if (total === 0) {
            page.value = 0;
            return;
        }
        page.value = Math.max(1, Math.min(total, Math.round(n)));
    };
    const next = (): void => { goTo(page.value + 1); };
    const previous = (): void => { goTo(page.value - 1); };
    const pageNumbers = (): number[] =>
        pageWindow(page.value, pageCount.value, windowSize);
    const label = opts.label ?? "Paginación";
    return {
        page,
        pageCount,
        goTo,
        next,
        previous,
        pageNumbers,
        pageProps(n: number) {
            return {
                role: "button",
                label: `Página ${n}`,
                selected: page.value === n,
                onPress: () => goTo(n),
            };
        },
        render(): UIResult {
            return ui`
                <row role="navigation" label=${label}
                    style=${{ gap: 4, alignItems: "center" }}>
                    <button role="button" label="Página anterior"
                        disabled=${computed(() => page.value <= 1)}
                        @press=${previous}
                        style=${{ padding: 8 }}>
                        <text>‹</text>
                    </button>
                    ${() => pageNumbers().map((n) => ui`
                        <button role="button" label=${`Página ${n}`}
                            selected=${computed(() => page.value === n)}
                            @press=${() => goTo(n)}
                            style=${{ padding: 8 }}>
                            <text>${String(n)}</text>
                        </button>
                    `)}
                    <button role="button" label="Página siguiente"
                        disabled=${computed(() =>
                            page.value >= pageCount.value)}
                        @press=${next}
                        style=${{ padding: 8 }}>
                        <text>›</text>
                    </button>
                </row>
            `;
        },
    };
}
