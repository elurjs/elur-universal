// packages/universal-ui/src/components/navigation.ts
// AppBar, responsive NavigationShell (BottomNav <-> Sidebar), SheetModal, and PageContainer.

import type { RichEvent, RichNode, RichValue } from "@elurjs/universal/sdui";
import type { ResolvedDesignSystem } from "../tokens/presets";
import { buildText, buildVectorIcon } from "./base";

export interface AppBarProps {
    id?: string;
    title: string | RichValue;
    subtitle?: string | RichValue;
    leadingIcon?: string;
    onLeadingPress?: RichEvent;
    trailingNode?: RichNode;
    style?: Record<string, RichValue>;
}

export function buildAppBar(ds: ResolvedDesignSystem, opts: AppBarProps): RichNode {
    const p = ds.palette;
    const cols = [
        opts.leadingIcon ? "auto" : null,
        "minmax(0, 1fr)",
        opts.trailingNode ? "auto" : null,
    ].filter(Boolean).join(" ");

    const children: RichNode[] = [];
    if (opts.leadingIcon) {
        children.push({
            type: "button",
            props: {
                label: "Navegación",
                stateStyle: {
                    hovered: { backgroundColor: p.bg.surfaceSubtle },
                    pressed: { opacity: ds.ergonomics.pressOpacity },
                },
            },
            ...(opts.onLeadingPress ? { events: { press: opts.onLeadingPress } } : {}),
            children: [buildVectorIcon(ds, { name: opts.leadingIcon, size: "md", tone: "primary", decorative: true })],
            style: {
                width: 44,
                height: 44,
                borderRadius: ds.radius.sm,
                justifyContent: "center",
                alignItems: "center",
                backgroundColor: "transparent",
            },
        });
    }

    children.push({
        type: "column",
        style: { minWidth: 0, gap: 2 },
        children: [
            buildText(ds, { text: opts.title, variant: "h2", tone: "primary", maxLines: 1, ellipsize: "tail" }),
            ...(opts.subtitle !== undefined
                ? [buildText(ds, { text: opts.subtitle, variant: "caption", tone: "secondary", maxLines: 1, ellipsize: "tail" })]
                : []),
        ],
    });

    if (opts.trailingNode) children.push(opts.trailingNode);

    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "row",
        props: { role: "banner" },
        children,
        style: {
            display: "grid",
            gridTemplateColumns: cols,
            alignItems: "center",
            gap: ds.space[3],
            minHeight: 56,
            paddingInline: ds.space[4],
            paddingBlock: ds.space[2],
            backgroundColor: p.bg.surface,
            borderBottomWidth: 1,
            borderColor: p.border.subtle,
            ...(opts.style ?? {}),
        },
    };
}

export interface NavItemSpec {
    id: string;
    label: string;
    icon: string;
}

export interface NavigationShellProps {
    id: string;
    items: NavItemSpec[];
    activeSignal: string;
    viewportSignal?: string;
    header?: RichNode;
    content: RichNode;
}

/** Responsive NavigationShell: BottomNav on mobile (<840), Taffy Grid Sidebar on desktop (>=840). */
export function buildNavigationShell(
    ds: ResolvedDesignSystem,
    opts: NavigationShellProps,
): RichNode {
    const p = ds.palette;
    const vwRef = opts.viewportSignal ?? "vw";
    const count = Math.max(1, opts.items.length);

    const navButton = (item: NavItemSpec, idx: number, sidebar: boolean): RichNode => {
        const activeExpr = { eq: [{ ref: opts.activeSignal }, idx] };
        return {
            id: `${opts.id}:${sidebar ? "side" : "bot"}:${idx}`,
            type: "button",
            props: {
                role: "tab",
                label: item.label,
                selected: { expr: activeExpr },
                stateStyle: {
                    hovered: { backgroundColor: p.bg.surfaceSubtle },
                    pressed: { opacity: ds.ergonomics.pressOpacity },
                },
            },
            events: {
                press: { do: [{ set: opts.activeSignal, value: { lit: idx } }] },
            },
            children: [
                buildVectorIcon(ds, { name: item.icon, size: "sm", tone: "secondary", decorative: true }),
                {
                    type: "text",
                    text: item.label,
                    props: { maxLines: 1, textOverflow: "ellipsis" },
                    style: {
                        fontSize: sidebar ? ds.typography.label.fontSize : ds.typography.caption.fontSize,
                        lineHeight: sidebar ? ds.typography.label.lineHeight : ds.typography.caption.lineHeight,
                        fontWeight: { expr: { if: [activeExpr, 600, 500] } },
                        color: { expr: { if: [activeExpr, p.accent.text, p.text.secondary] } },
                    },
                },
            ],
            style: {
                flexDirection: sidebar ? "row" : "column",
                justifyContent: sidebar ? "flex-start" : "center",
                alignItems: "center",
                gap: sidebar ? ds.space[3] : ds.space[1],
                minHeight: 48,
                paddingInline: sidebar ? ds.space[3] : ds.space[2],
                paddingBlock: ds.space[2],
                borderRadius: sidebar ? ds.radius.sm : 0,
                backgroundColor: { expr: { if: [activeExpr, p.accent.soft, "transparent"] } },
                ...(ds.ergonomics.showHoverCursor ? { cursor: "pointer" } : {}),
            },
        };
    };

    const desktopShell: RichNode = {
        type: "column",
        style: {
            display: "grid",
            gridTemplateColumns: "240px minmax(0, 1fr)",
            ...(opts.header ? { gridTemplateRows: "auto minmax(0, 1fr)" } : {}),
            flex: 1,
            backgroundColor: p.bg.canvas,
        },
        children: [
            ...(opts.header ? [{
                type: "column" as const,
                style: { gridColumn: "1 / -1" },
                children: [opts.header],
            }] : []),
            {
                type: "column",
                props: { role: "navigation", label: "Navegación principal" },
                style: {
                    padding: ds.space[3],
                    gap: ds.space[1],
                    backgroundColor: p.bg.surface,
                    borderInlineEndWidth: 1,
                    borderColor: p.border.subtle,
                },
                children: opts.items.map((it, i) => navButton(it, i, true)),
            },
            {
                type: "scroll-view",
                style: { flex: 1, minWidth: 0 },
                children: [opts.content],
            },
        ],
    };

    const mobileShell: RichNode = {
        type: "column",
        style: { flex: 1, backgroundColor: p.bg.canvas },
        children: [
            ...(opts.header ? [opts.header] : []),
            {
                type: "scroll-view",
                style: { flex: 1 },
                children: [opts.content],
            },
            {
                type: "row",
                props: { role: "navigation", label: "Navegación inferior" },
                style: {
                    display: "grid",
                    gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))`,
                    minHeight: 60,
                    backgroundColor: p.bg.surface,
                    borderTopWidth: 1,
                    borderColor: p.border.subtle,
                },
                children: opts.items.map((it, i) => navButton(it, i, false)),
            },
        ],
    };

    return {
        id: opts.id,
        when: { gte: [{ ref: vwRef }, 840] },
        then: desktopShell,
        else: mobileShell,
    };
}

export interface SheetModalProps {
    id: string;
    openSignal: string;
    title: string | RichValue;
    content: RichNode;
    onClose?: RichEvent;
}

export function buildSheetModal(ds: ResolvedDesignSystem, opts: SheetModalProps): RichNode {
    const p = ds.palette;
    const closeEvent: RichEvent = opts.onClose ?? {
        do: [{ set: opts.openSignal, value: { lit: false } }],
    };

    return {
        id: opts.id,
        when: { ref: opts.openSignal },
        then: {
            type: "column",
            props: { role: "dialog", label: opts.title },
            style: {
                position: "absolute",
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
                backgroundColor: p.bg.scrim,
                justifyContent: "center",
                alignItems: "center",
                padding: ds.space[4],
                zIndex: ds.zIndex.modal,
            },
            children: [
                {
                    type: "column",
                    style: {
                        width: "100%",
                        maxWidth: 480,
                        padding: ds.space[5],
                        gap: ds.space[4],
                        borderRadius: ds.radius.lg,
                        backgroundColor: p.bg.surfaceElevated,
                        borderWidth: 1,
                        borderColor: p.border.subtle,
                        boxShadow: ds.shadowCss("lg"),
                    },
                    children: [
                        {
                            type: "row",
                            style: {
                                display: "grid",
                                gridTemplateColumns: "minmax(0, 1fr) auto",
                                alignItems: "center",
                                gap: ds.space[2],
                            },
                            children: [
                                buildText(ds, { text: opts.title, variant: "h2", tone: "primary" }),
                                {
                                    type: "button",
                                    props: { label: "Cerrar" },
                                    events: { press: closeEvent },
                                    children: [buildVectorIcon(ds, { name: "x", size: "sm", tone: "secondary", decorative: true })],
                                    style: {
                                        width: 44,
                                        height: 44,
                                        borderRadius: ds.radius.sm,
                                        justifyContent: "center",
                                        alignItems: "center",
                                        backgroundColor: "transparent",
                                    },
                                },
                            ],
                        },
                        opts.content,
                    ],
                },
            ],
        },
    };
}

export interface PageContainerProps {
    id?: string;
    maxWidth?: number;
    children: RichNode[];
    style?: Record<string, RichValue>;
}

/** Root page wrapper with optimal desktop reading width and canvas background. */
export function buildPageContainer(ds: ResolvedDesignSystem, opts: PageContainerProps): RichNode {
    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "column",
        children: opts.children,
        style: {
            width: "100%",
            maxWidth: opts.maxWidth ?? 960,
            marginInline: "auto",
            paddingInline: ds.space[4],
            paddingBlock: ds.space[4],
            gap: ds.space[4],
            ...(opts.style ?? {}),
        },
    };
}
