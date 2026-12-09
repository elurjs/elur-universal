// packages/universal-ui/src/components/feedback.ts
// Feedback & form layout components: ProgressBar, Spinner, Skeleton, Toast, EmptyState, Switch, FormGrid.

import type { RichEvent, RichNode, RichValue } from "@elurjs/universal/sdui";
import type { ToneName } from "../tokens/palette";
import type { ResolvedDesignSystem } from "../tokens/presets";
import { buildButton, buildText, buildVectorIcon, resolveToneTokens } from "./base";

export interface ProgressBarProps {
    id?: string;
    value: number;
    max?: number;
    tone?: ToneName;
    label?: string | RichValue;
    style?: Record<string, RichValue>;
}

export function buildProgressBar(ds: ResolvedDesignSystem, opts: ProgressBarProps): RichNode {
    const max = opts.max && opts.max > 0 ? opts.max : 100;
    const pct = Math.max(0, Math.min(100, Math.round((opts.value / max) * 100)));
    const p = ds.palette;
    const fillColor = opts.tone ? resolveToneTokens(ds, opts.tone).solid : p.accent.solid;

    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "column",
        style: { gap: ds.space[1], width: "100%", ...(opts.style ?? {}) },
        children: [
            ...(opts.label !== undefined
                ? [buildText(ds, { text: opts.label, variant: "caption", tone: "secondary" })]
                : []),
            {
                type: "column",
                props: { role: "progressbar", valueNow: pct, valueMin: 0, valueMax: 100 },
                style: {
                    width: "100%",
                    height: 6,
                    borderRadius: ds.radius.full,
                    backgroundColor: p.bg.surfaceMuted,
                    overflow: "hidden",
                },
                children: [
                    {
                        type: "column",
                        style: {
                            width: `${pct}%`,
                            height: 6,
                            borderRadius: ds.radius.full,
                            backgroundColor: fillColor,
                        },
                    },
                ],
            },
        ],
    };
}

export interface SpinnerProps {
    id?: string;
    size?: number;
    color?: string;
    label?: string;
}

export function buildSpinner(ds: ResolvedDesignSystem, opts: SpinnerProps = {}): RichNode {
    const size = opts.size ?? 20;
    const stroke = opts.color ?? ds.palette.accent.solid;
    const r = Math.max(4, size / 2 - 2);
    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "canvas",
        props: {
            role: "progressbar",
            label: opts.label ?? "Cargando",
            draw: [
                { op: "circle", x: size / 2, y: size / 2, r, stroke: ds.palette.bg.surfaceMuted, lineWidth: 2 },
                { op: "arc", x: size / 2, y: size / 2, r, startAngle: 0, endAngle: 4.2, stroke, lineWidth: 2 },
            ],
        },
        style: { width: size, height: size, aspectRatio: 1, flexShrink: 0 },
    };
}

export interface SkeletonProps {
    id?: string;
    variant?: "text" | "rect" | "circle";
    width?: number | string;
    height?: number;
    aspectRatio?: number;
    lines?: number;
    style?: Record<string, RichValue>;
}

export function buildSkeleton(ds: ResolvedDesignSystem, opts: SkeletonProps = {}): RichNode {
    const p = ds.palette;
    const variant = opts.variant ?? "rect";
    if (variant === "text" && (opts.lines ?? 1) > 1) {
        const count = opts.lines ?? 3;
        return {
            ...(opts.id ? { id: opts.id } : {}),
            type: "column",
            style: { gap: ds.space[2], width: opts.width ?? "100%", ...(opts.style ?? {}) },
            children: Array.from({ length: count }, (_, idx) => ({
                type: "column",
                style: {
                    width: idx === count - 1 ? "72%" : "100%",
                    height: opts.height ?? 14,
                    borderRadius: ds.radius.xs,
                    backgroundColor: p.bg.surfaceMuted,
                },
            })),
        };
    }

    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "column",
        style: {
            width: opts.width ?? (variant === "circle" ? 40 : "100%"),
            height: opts.height ?? (variant === "circle" ? 40 : variant === "text" ? 14 : 96),
            ...(opts.aspectRatio ? { aspectRatio: opts.aspectRatio } : variant === "circle" ? { aspectRatio: 1 } : {}),
            borderRadius: variant === "circle" ? ds.radius.full : variant === "text" ? ds.radius.xs : ds.radius.md,
            backgroundColor: p.bg.surfaceMuted,
            ...(opts.style ?? {}),
        },
    };
}

export interface ToastProps {
    id?: string;
    message: string | RichValue;
    tone?: ToneName;
    actionLabel?: string;
    onAction?: RichEvent;
    style?: Record<string, RichValue>;
}

export function buildToast(ds: ResolvedDesignSystem, opts: ToastProps): RichNode {
    const tone = resolveToneTokens(ds, opts.tone ?? "info");
    const p = ds.palette;
    const children: RichNode[] = [
        buildVectorIcon(ds, {
            name: opts.tone === "success"
                ? "check-circle"
                : opts.tone === "danger"
                    ? "alert-circle"
                    : opts.tone === "warning"
                        ? "alert-triangle"
                        : "info",
            size: "sm",
            color: tone.solid,
            decorative: true,
        }),
        buildText(ds, { text: opts.message, variant: "bodySm", tone: "primary", maxLines: 2, ellipsize: "tail" }),
    ];
    if (opts.actionLabel) {
        children.push(buildButton(ds, {
            label: opts.actionLabel,
            variant: "ghost",
            size: "sm",
            ...(opts.onAction ? { events: { press: opts.onAction } } : {}),
        }));
    }

    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "row",
        props: { role: "status" },
        children,
        style: {
            position: "absolute",
            bottom: ds.space[4],
            insetInline: ds.space[4],
            display: "grid",
            gridTemplateColumns: opts.actionLabel ? "auto minmax(0, 1fr) auto" : "auto minmax(0, 1fr)",
            alignItems: "center",
            gap: ds.space[3],
            paddingInline: ds.space[4],
            paddingBlock: ds.space[3],
            borderRadius: ds.radius.md,
            backgroundColor: p.bg.surfaceElevated,
            borderWidth: 1,
            borderColor: tone.border,
            borderInlineStartWidth: 3,
            boxShadow: ds.shadowCss("lg"),
            zIndex: ds.zIndex.toast,
            ...(opts.style ?? {}),
        },
    };
}

export interface EmptyStateProps {
    id?: string;
    icon?: string;
    title: string | RichValue;
    description?: string | RichValue;
    actionLabel?: string;
    onAction?: RichEvent;
    style?: Record<string, RichValue>;
}

export function buildEmptyState(ds: ResolvedDesignSystem, opts: EmptyStateProps): RichNode {
    const p = ds.palette;
    const children: RichNode[] = [
        {
            type: "row",
            style: {
                width: 56,
                height: 56,
                aspectRatio: 1,
                borderRadius: ds.radius.full,
                backgroundColor: p.bg.surfaceSubtle,
                justifyContent: "center",
                alignItems: "center",
            },
            children: [
                buildVectorIcon(ds, { name: opts.icon ?? "layers", size: "lg", tone: "muted", decorative: true }),
            ],
        },
        buildText(ds, { text: opts.title, variant: "title", tone: "primary", align: "center" }),
    ];
    if (opts.description !== undefined) {
        children.push(buildText(ds, {
            text: opts.description,
            variant: "bodySm",
            tone: "secondary",
            align: "center",
            style: { maxWidth: 320 },
        }));
    }
    if (opts.actionLabel) {
        children.push(buildButton(ds, {
            label: opts.actionLabel,
            variant: "tonal",
            size: "md",
            ...(opts.onAction ? { events: { press: opts.onAction } } : {}),
        }));
    }

    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "column",
        children,
        style: {
            alignItems: "center",
            justifyContent: "center",
            gap: ds.space[3],
            padding: ds.space[8],
            ...(opts.style ?? {}),
        },
    };
}

export interface SwitchProps {
    id?: string;
    label: string | RichValue;
    description?: string | RichValue;
    checked: boolean | RichValue;
    disabled?: boolean;
    events?: Record<string, RichEvent>;
    style?: Record<string, RichValue>;
}

export function buildSwitch(ds: ResolvedDesignSystem, opts: SwitchProps): RichNode {
    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "row",
        style: {
            display: "grid",
            gridTemplateColumns: "minmax(0, 1fr) auto",
            alignItems: "center",
            gap: ds.space[3],
            minHeight: Math.max(44, ds.ergonomics.minTouchHeight),
            ...(opts.style ?? {}),
        },
        children: [
            {
                type: "column",
                style: { minWidth: 0, gap: 2 },
                children: [
                    buildText(ds, { text: opts.label, variant: "body", tone: "primary" }),
                    ...(opts.description !== undefined
                        ? [buildText(ds, { text: opts.description, variant: "caption", tone: "secondary" })]
                        : []),
                ],
            },
            {
                type: "switch",
                props: {
                    checked: opts.checked,
                    ...(opts.disabled ? { disabled: true } : {}),
                    ...(typeof opts.label === "string" ? { label: opts.label } : {}),
                },
                ...(opts.events ? { events: opts.events } : {}),
                style: { minWidth: 44, minHeight: 44 },
            },
        ],
    };
}

export interface FormGridProps {
    id?: string;
    minFieldWidth?: number;
    gap?: number;
    children: RichNode[];
    style?: Record<string, RichValue>;
}

/** Responsive Taffy CSS Grid form container (`repeat(auto-fit, minmax(260px, 1fr))`). */
export function buildFormGrid(ds: ResolvedDesignSystem, opts: FormGridProps): RichNode {
    const minW = Math.max(200, opts.minFieldWidth ?? 260);
    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "column",
        children: opts.children,
        style: {
            display: "grid",
            gridTemplateColumns: `repeat(auto-fit, minmax(${minW}px, 1fr))`,
            gap: opts.gap ?? ds.space[4],
            ...(opts.style ?? {}),
        },
    };
}
