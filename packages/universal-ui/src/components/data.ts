// packages/universal-ui/src/components/data.ts
// Rich data components built on Taffy CSS Grid Level 1, baseline alignment, and aspectRatio.

import type { RichEvent, RichNode, RichValue } from "@elurjs/universal/sdui";
import type { ToneName } from "../tokens/palette";
import type { ResolvedDesignSystem } from "../tokens/presets";
import { buildCard, buildText, buildVectorIcon, resolveToneTokens } from "./base";

export interface BadgeProps {
    id?: string;
    label: string | RichValue;
    tone?: ToneName;
    variant?: "soft" | "solid" | "outline";
    dot?: boolean;
    leadingIcon?: string;
    events?: Record<string, RichEvent>;
    style?: Record<string, RichValue>;
}

export function buildBadge(ds: ResolvedDesignSystem, opts: BadgeProps): RichNode {
    const tone = resolveToneTokens(ds, opts.tone ?? "neutral");
    const variant = opts.variant ?? "soft";
    const bg = variant === "solid" ? tone.solid : variant === "outline" ? "transparent" : tone.soft;
    const fg = variant === "solid" ? "#FFFFFF" : tone.text;
    const borderColor = variant === "solid" ? "transparent" : tone.border;

    const children: RichNode[] = [];
    if (opts.dot) {
        children.push({
            type: "column",
            style: {
                width: 6,
                height: 6,
                borderRadius: ds.radius.full,
                backgroundColor: variant === "solid" ? "#FFFFFF" : tone.solid,
                flexShrink: 0,
            },
        });
    }
    if (opts.leadingIcon) {
        children.push(buildVectorIcon(ds, {
            name: opts.leadingIcon,
            size: "xs",
            color: fg,
            decorative: true,
        }));
    }
    children.push(buildText(ds, {
        text: opts.label,
        variant: "caption",
        color: fg,
        maxLines: 1,
        ellipsize: "tail",
        style: { flexShrink: 0 },
    }));

    const interactive = Boolean(opts.events && Object.keys(opts.events).length > 0);
    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: interactive ? "button" : "row",
        ...(opts.events ? { events: opts.events } : {}),
        ...(interactive ? {
            props: {
                stateStyle: {
                    pressed: { opacity: ds.ergonomics.pressOpacity },
                    hovered: { borderColor: tone.solid },
                },
            },
        } : {}),
        children,
        style: {
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: ds.space[1],
            paddingInline: ds.space[3],
            paddingBlock: ds.space[1],
            ...(interactive ? { minHeight: Math.max(36, ds.ergonomics.minTouchHeight) } : {}),
            borderRadius: ds.radius.full,
            backgroundColor: bg,
            borderWidth: variant === "solid" ? 0 : 1,
            borderColor,
            alignSelf: "flex-start",
            flexShrink: 0,
            ...(opts.style ?? {}),
        },
    };
}

export const buildChip = buildBadge;

export interface StatCardProps {
    id?: string;
    label: string | RichValue;
    value: string | RichValue;
    unit?: string | RichValue;
    delta?: string | RichValue;
    deltaTone?: ToneName;
    icon?: string;
    style?: Record<string, RichValue>;
}

/** KPI card using baseline alignment for display value + unit/delta. */
export function buildStatCard(ds: ResolvedDesignSystem, opts: StatCardProps): RichNode {
    const p = ds.palette;
    const topChildren: RichNode[] = [
        buildText(ds, {
            text: opts.label,
            variant: "bodySm",
            tone: "secondary",
            maxLines: 1,
            ellipsize: "tail",
        }),
    ];
    if (opts.icon) {
        topChildren.push({
            type: "row",
            style: {
                width: 32,
                height: 32,
                aspectRatio: 1,
                borderRadius: ds.radius.sm,
                backgroundColor: p.accent.soft,
                justifyContent: "center",
                alignItems: "center",
                flexShrink: 0,
            },
            children: [
                buildVectorIcon(ds, { name: opts.icon, size: "sm", color: p.accent.text, decorative: true }),
            ],
        });
    }

    const valueRowChildren: RichNode[] = [
        buildText(ds, {
            text: opts.value,
            variant: "display",
            tone: "primary",
            tabularNums: true,
            maxLines: 1,
            ellipsize: "tail",
        }),
    ];
    if (opts.unit !== undefined) {
        valueRowChildren.push(buildText(ds, {
            text: opts.unit,
            variant: "caption",
            tone: "muted",
            maxLines: 1,
        }));
    }

    const cardChildren: RichNode[] = [
        {
            type: "row",
            style: {
                display: "grid",
                gridTemplateColumns: opts.icon ? "minmax(0, 1fr) auto" : "minmax(0, 1fr)",
                alignItems: "center",
                gap: ds.space[2],
            },
            children: topChildren,
        },
        {
            type: "row",
            style: {
                alignItems: "baseline",
                gap: ds.space[1],
            },
            children: valueRowChildren,
        },
    ];

    if (opts.delta !== undefined) {
        cardChildren.push(buildBadge(ds, {
            label: opts.delta,
            tone: opts.deltaTone ?? "neutral",
            variant: "soft",
        }));
    }

    return buildCard(ds, {
        id: opts.id,
        variant: "elevated",
        padding: "md",
        children: cardChildren,
        style: opts.style,
    });
}

export interface StatGridProps {
    id?: string;
    minItemWidth?: number;
    gap?: number;
    children: RichNode[];
    style?: Record<string, RichValue>;
}

/** Responsive Taffy CSS Grid container (`repeat(auto-fit, minmax(156px, 1fr))`). */
export function buildStatGrid(ds: ResolvedDesignSystem, opts: StatGridProps): RichNode {
    const minW = Math.max(120, opts.minItemWidth ?? 156);
    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "column",
        children: opts.children,
        style: {
            display: "grid",
            gridTemplateColumns: `repeat(auto-fit, minmax(${minW}px, 1fr))`,
            gap: opts.gap ?? ds.space[3],
            ...(opts.style ?? {}),
        },
    };
}

export interface ListItemProps {
    id?: string;
    overline?: string | RichValue;
    title: string | RichValue;
    subtitle?: string | RichValue;
    leadingIcon?: string;
    leadingNode?: RichNode;
    badgeLabel?: string | RichValue;
    badgeTone?: ToneName;
    trailingNode?: RichNode;
    chevron?: boolean;
    divider?: boolean;
    events?: Record<string, RichEvent>;
    style?: Record<string, RichValue>;
}

/** Taffy CSS Grid row (`auto minmax(0, 1fr) auto`) — text never pushes or clips trailing badges. */
export function buildListItem(ds: ResolvedDesignSystem, opts: ListItemProps): RichNode {
    const p = ds.palette;
    const hasLeading = Boolean(opts.leadingNode || opts.leadingIcon);
    const hasTrailing = Boolean(opts.trailingNode || opts.badgeLabel || opts.chevron);

    const cols = [
        hasLeading ? "auto" : null,
        "minmax(0, 1fr)",
        hasTrailing ? "auto" : null,
    ].filter(Boolean).join(" ");

    const rowChildren: RichNode[] = [];
    if (opts.leadingNode) {
        rowChildren.push(opts.leadingNode);
    } else if (opts.leadingIcon) {
        rowChildren.push({
            type: "row",
            style: {
                width: 36,
                height: 36,
                aspectRatio: 1,
                borderRadius: ds.radius.sm,
                backgroundColor: p.bg.surfaceSubtle,
                justifyContent: "center",
                alignItems: "center",
                flexShrink: 0,
            },
            children: [
                buildVectorIcon(ds, { name: opts.leadingIcon, size: "sm", tone: "secondary", decorative: true }),
            ],
        });
    }

    const bodyChildren: RichNode[] = [];
    if (opts.overline !== undefined) {
        bodyChildren.push(buildText(ds, { text: opts.overline, variant: "caption", tone: "muted", maxLines: 1, ellipsize: "tail" }));
    }
    bodyChildren.push(buildText(ds, { text: opts.title, variant: "title", tone: "primary", maxLines: 1, ellipsize: "tail" }));
    if (opts.subtitle !== undefined) {
        bodyChildren.push(buildText(ds, { text: opts.subtitle, variant: "bodySm", tone: "secondary", maxLines: 2, ellipsize: "tail" }));
    }
    rowChildren.push({
        type: "column",
        style: { minWidth: 0, gap: 2 },
        children: bodyChildren,
    });

    if (hasTrailing) {
        const trailingChildren: RichNode[] = [];
        if (opts.badgeLabel !== undefined) {
            trailingChildren.push(buildBadge(ds, {
                label: opts.badgeLabel,
                tone: opts.badgeTone ?? "neutral",
                variant: "soft",
            }));
        }
        if (opts.trailingNode) trailingChildren.push(opts.trailingNode);
        if (opts.chevron) {
            trailingChildren.push(buildVectorIcon(ds, { name: "chevron-right", size: "sm", tone: "muted", decorative: true }));
        }
        rowChildren.push({
            type: "row",
            style: { alignItems: "center", gap: ds.space[2], flexShrink: 0 },
            children: trailingChildren,
        });
    }

    const interactive = Boolean(opts.events && Object.keys(opts.events).length > 0);
    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: interactive ? "button" : "row",
        ...(opts.events ? { events: opts.events } : {}),
        ...(interactive ? {
            props: {
                stateStyle: {
                    hovered: { backgroundColor: p.bg.surfaceSubtle },
                    pressed: { opacity: ds.ergonomics.pressOpacity },
                },
            },
        } : {}),
        children: rowChildren,
        style: {
            display: "grid",
            gridTemplateColumns: cols,
            alignItems: "center",
            gap: ds.space[3],
            paddingInline: ds.space[4],
            paddingBlock: ds.space[3],
            minHeight: 56,
            backgroundColor: p.bg.surface,
            ...(opts.divider ? { borderBottomWidth: 1, borderColor: p.border.subtle } : {}),
            ...(interactive && ds.ergonomics.showHoverCursor ? { cursor: "pointer" } : {}),
            ...(opts.style ?? {}),
        },
    };
}

export interface AvatarProps {
    id?: string;
    src?: string | RichValue;
    initials?: string | RichValue;
    size?: "sm" | "md" | "lg" | number;
    status?: "online" | "busy" | "offline";
    style?: Record<string, RichValue>;
}

export function buildAvatar(ds: ResolvedDesignSystem, opts: AvatarProps): RichNode {
    const px = typeof opts.size === "number"
        ? opts.size
        : opts.size === "sm" ? 32 : opts.size === "lg" ? 56 : 40;
    const p = ds.palette;
    const children: RichNode[] = [];

    if (opts.src) {
        children.push({
            type: "image",
            props: { src: opts.src, label: typeof opts.initials === "string" ? opts.initials : "Avatar" },
            style: { width: px, height: px, borderRadius: ds.radius.full, objectFit: "cover" },
        });
    } else {
        children.push(buildText(ds, {
            text: opts.initials ?? "?",
            variant: px >= 48 ? "title" : "label",
            color: p.accent.text,
            align: "center",
        }));
    }

    if (opts.status) {
        const dotColor = opts.status === "online"
            ? p.tone.success.solid
            : opts.status === "busy"
                ? p.tone.danger.solid
                : p.text.muted;
        children.push({
            type: "column",
            style: {
                position: "absolute",
                bottom: 0,
                insetInlineEnd: 0,
                width: Math.max(10, Math.round(px * 0.28)),
                height: Math.max(10, Math.round(px * 0.28)),
                borderRadius: ds.radius.full,
                backgroundColor: dotColor,
                borderWidth: 2,
                borderColor: p.bg.surface,
            },
        });
    }

    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "column",
        children,
        style: {
            width: px,
            height: px,
            aspectRatio: 1,
            borderRadius: ds.radius.full,
            backgroundColor: p.accent.soft,
            justifyContent: "center",
            alignItems: "center",
            flexShrink: 0,
            ...(opts.style ?? {}),
        },
    };
}
