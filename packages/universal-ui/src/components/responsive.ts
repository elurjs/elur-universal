// packages/universal-ui/src/components/responsive.ts
// Elur Forma first-class responsive layout primitives built on Taffy 0.14 CSS Grid & Breakpoints.

import type { RichNode, RichValue } from "@elurjs/universal/sdui";
import type { ResolvedDesignSystem } from "../tokens/presets";

export const RESPONSIVE_BREAKPOINTS = {
    compact: 600,
    medium: 840,
    expanded: 1040,
} as const;

export interface PageProps {
    id?: string;
    maxWidth?: number;
    paddingInline?: number;
    paddingBottom?: number;
    gap?: number;
    children: RichNode[];
    style?: Record<string, RichValue>;
}

/** Responsive centered page container (`maxWidth: 1040` on desktop/web, full-bleed fluid on mobile, generous scroll bottom inset). */
export function buildPage(ds: ResolvedDesignSystem, opts: PageProps): RichNode {
    const padBottom = opts.paddingBottom ?? (ds.ergonomics.isTouchPrimary ? 72 : 40);
    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "column",
        children: opts.children,
        style: {
            width: "100%",
            maxWidth: opts.maxWidth ?? RESPONSIVE_BREAKPOINTS.expanded,
            alignSelf: "center",
            paddingInline: opts.paddingInline ?? ds.space[4],
            paddingTop: ds.space[4],
            paddingBottom: padBottom,
            gap: opts.gap ?? ds.space[4],
            ...(opts.style ?? {}),
        },
    };
}

export interface GridProps {
    id?: string;
    minItemWidth?: number;
    columns?: number;
    gap?: number;
    children: RichNode[];
    style?: Record<string, RichValue>;
}

/** General-purpose responsive Taffy CSS Grid container (`repeat(auto-fit, minmax(...))` or fixed column count). */
export function buildGrid(ds: ResolvedDesignSystem, opts: GridProps): RichNode {
    const template = opts.columns && opts.columns > 0
        ? `repeat(${Math.round(opts.columns)}, minmax(0, 1fr))`
        : `repeat(auto-fit, minmax(${Math.max(120, opts.minItemWidth ?? 260)}px, 1fr))`;
    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "column",
        children: opts.children,
        style: {
            display: "grid",
            gridTemplateColumns: template,
            gap: opts.gap ?? ds.space[4],
            width: "100%",
            ...(opts.style ?? {}),
        },
    };
}

export type SplitRatio = "50/50" | "60/40" | "65/35" | "sidebar";

export interface SplitProps {
    id?: string;
    ratio?: SplitRatio;
    breakpoint?: number;
    viewportSignal?: string;
    gap?: number;
    primary: RichNode;
    secondary: RichNode;
    style?: Record<string, RichValue>;
}

const SPLIT_TEMPLATES: Record<SplitRatio, string> = {
    "50/50": "minmax(0, 1fr) minmax(0, 1fr)",
    "60/40": "minmax(0, 1.5fr) minmax(0, 1fr)",
    "65/35": "minmax(0, 1.85fr) minmax(0, 1fr)",
    sidebar: "260px minmax(0, 1fr)",
};

/** Responsive 2-pane Taffy layout:
 *  - Default (no `viewportSignal`): pure intrinsic Taffy CSS Grid `repeat(auto-fit, minmax(326px, 1fr))`
 *    which stacks 1-column on mobile/compact (`<=668px` inner width, 0px overflow down to 360px) and
 *    splits into 2 balanced side-by-side columns on tablet/desktop/web (`>=700px` / centered `1040px`)
 *    with ZERO JS viewport signals required.
 *  - With explicit `viewportSignal` (e.g. `"vw"`): switches at `breakpoint` to exact asymmetric grid tracks
 *    (`60/40`, `65/35`, `sidebar`). */
export function buildSplit(ds: ResolvedDesignSystem, opts: SplitProps): RichNode {
    const bp = opts.breakpoint ?? RESPONSIVE_BREAKPOINTS.medium;
    const gap = opts.gap ?? ds.space[4];

    if (!opts.viewportSignal) {
        // Pure intrinsic Taffy CSS Grid: 1 col on mobile (360-660px), 2 cols on tablet/desktop (700-1040px+).
        const minPane = Math.max(260, Math.min(326, Math.round((bp - gap) / 2)));
        return {
            ...(opts.id ? { id: opts.id } : {}),
            type: "column",
            style: {
                display: "grid",
                gridTemplateColumns: `repeat(auto-fit, minmax(${minPane}px, 1fr))`,
                alignItems: "start",
                gap,
                width: "100%",
                ...(opts.style ?? {}),
            },
            children: [opts.primary, opts.secondary],
        };
    }

    const template = SPLIT_TEMPLATES[opts.ratio ?? "60/40"];
    const desktopGrid: RichNode = {
        type: "column",
        style: {
            display: "grid",
            gridTemplateColumns: template,
            alignItems: "start",
            gap,
            width: "100%",
            ...(opts.style ?? {}),
        },
        children: [opts.primary, opts.secondary],
    };

    const mobileStack: RichNode = {
        type: "column",
        style: {
            gap,
            width: "100%",
            ...(opts.style ?? {}),
        },
        children: [opts.primary, opts.secondary],
    };

    return {
        ...(opts.id ? { id: opts.id } : {}),
        when: { gte: [{ ref: opts.viewportSignal }, bp] },
        then: desktopGrid,
        else: mobileStack,
    };
}
