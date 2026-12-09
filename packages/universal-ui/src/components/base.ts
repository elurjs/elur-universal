// packages/universal-ui/src/components/base.ts
// Core 6 elevated components built on Taffy 0.14 (CSS Grid, Logical Edges, stateStyle, Vector Icons).

import type { RichEvent, RichNode, RichValue } from "@elurjs/universal/sdui";
import type { CanvasCmd } from "@elurjs/universal";
import { getVectorIconPaths, resolveA2uiVectorIcon } from "../icons";
import type { ResolvedDesignSystem } from "../tokens/presets";
import type { ToneName } from "../tokens/palette";
import type { TypographyRole } from "../tokens/typography";

export type ButtonVariant = "primary" | "secondary" | "tonal" | "outline" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";
export type CardVariant = "elevated" | "outlined" | "subtle";
export type CardPadding = "none" | "sm" | "md" | "lg";
export type TextTone =
    | "primary"
    | "secondary"
    | "muted"
    | "accent"
    | "success"
    | "warning"
    | "danger"
    | "onAccent";

function resolveTextColor(ds: ResolvedDesignSystem, tone: TextTone): string {
    const p = ds.palette;
    switch (tone) {
        case "secondary": return p.text.secondary;
        case "muted": return p.text.muted;
        case "accent": return p.accent.text;
        case "success": return p.tone.success.text;
        case "warning": return p.tone.warning.text;
        case "danger": return p.tone.danger.text;
        case "onAccent": return p.text.onAccent;
        default: return p.text.primary;
    }
}

export interface VectorIconProps {
    id?: string;
    name: string;
    paths?: readonly string[];
    size?: "xs" | "sm" | "md" | "lg" | number;
    color?: string;
    tone?: TextTone;
    strokeWidth?: number;
    label?: string;
    decorative?: boolean;
    style?: Record<string, RichValue>;
}

const ICON_SIZES: Record<"xs" | "sm" | "md" | "lg", number> = {
    xs: 14,
    sm: 16,
    md: 20,
    lg: 24,
};

/** Crisp 24x24 geometric vector icon rendered via IR `canvas` (`op: "path"`, ADR-0020). */
export function buildVectorIcon(
    ds: ResolvedDesignSystem,
    opts: VectorIconProps,
): RichNode {
    const px = typeof opts.size === "number"
        ? opts.size
        : ICON_SIZES[opts.size ?? "md"];
    const stroke = opts.color ?? resolveTextColor(ds, opts.tone ?? "primary");
    const paths = opts.paths ?? getVectorIconPaths(opts.name) ?? resolveA2uiVectorIcon(opts.name);
    const strokeWidth = opts.strokeWidth ?? 1.75;

    const fallbackGlyph = (): RichNode => ({
        ...(opts.id ? { id: opts.id } : {}),
        type: "text",
        text: "●",
        props: {
            role: "img",
            accessible: opts.decorative ? false : true,
            ...(opts.decorative ? {} : { label: opts.label ?? opts.name }),
        },
        style: {
            fontSize: Math.max(12, Math.round(px * 0.7)),
            lineHeight: 1,
            color: stroke,
            ...(opts.style ?? {}),
        },
    });

    if (!paths || paths.length === 0) {
        return fallbackGlyph();
    }

    const scale = px / 24;
    const commands: CanvasCmd[] = [
        { op: "save" },
        { op: "scale", x: scale, y: scale },
        ...paths.map((d): CanvasCmd => ({
            op: "path",
            d,
            stroke,
            lineWidth: strokeWidth,
        })),
        { op: "restore" },
    ];

    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "canvas",
        props: {
            draw: commands,
            role: "img",
            accessible: opts.decorative ? false : true,
            ...(opts.decorative ? {} : { label: opts.label ?? opts.name }),
        },
        style: {
            width: px,
            height: px,
            aspectRatio: 1,
            flexShrink: 0,
            ...(opts.style ?? {}),
        },
    };
}

export interface TextProps {
    id?: string;
    text: string | RichValue;
    variant?: TypographyRole;
    tone?: TextTone;
    color?: string;
    maxLines?: number;
    ellipsize?: "tail" | "middle" | "clip";
    align?: "start" | "center" | "end";
    tabularNums?: boolean;
    style?: Record<string, RichValue>;
}

export function buildText(ds: ResolvedDesignSystem, opts: TextProps): RichNode {
    const role = opts.variant ?? "body";
    const spec = ds.typography[role];
    const color = opts.color ?? resolveTextColor(ds, opts.tone ?? "primary");
    const textAlign = opts.align === "center"
        ? "center"
        : opts.align === "end"
            ? "right"
            : undefined;

    // ADR-0244: `tabular-nums` llega al IR como fontVariant — el opt
    // explícito gana al token tipográfico (display/caption/mono lo
    // activan por defecto; body no).
    const tabular = opts.tabularNums ?? spec.tabularNums === true;

    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "text",
        text: opts.text,
        props: {
            ...(opts.maxLines ? { maxLines: opts.maxLines } : {}),
            ...(opts.ellipsize && opts.ellipsize !== "clip" ? { textOverflow: "ellipsis" } : {}),
        },
        style: {
            fontSize: spec.fontSize,
            lineHeight: spec.lineHeight,
            fontWeight: spec.fontWeight,
            ...(spec.letterSpacing !== 0 ? { letterSpacing: spec.letterSpacing } : {}),
            fontFamily: spec.mono ? ds.fontFamilyMono : ds.fontFamilySans,
            color,
            ...(tabular ? { fontVariant: "tabular-nums" } : {}),
            ...(textAlign ? { textAlign } : {}),
            minWidth: 0,
            ...(opts.style ?? {}),
        },
    };
}

export interface ButtonProps {
    id?: string;
    label?: string | RichValue;
    children?: RichNode[];
    variant?: ButtonVariant;
    size?: ButtonSize;
    fullWidth?: boolean;
    loading?: boolean | RichValue;
    disabled?: boolean | RichValue;
    leadingIcon?: string;
    trailingIcon?: string;
    events?: Record<string, RichEvent>;
    style?: Record<string, RichValue>;
}

export function buildButton(ds: ResolvedDesignSystem, opts: ButtonProps): RichNode {
    const variant = opts.variant ?? "primary";
    const size = opts.size ?? "md";
    const p = ds.palette;
    const erg = ds.ergonomics;

    const sizeMinH = size === "sm"
        ? Math.max(36, erg.isTouchPrimary ? 44 : 36)
        : size === "lg"
            ? Math.max(50, erg.minTouchHeight)
            : Math.max(44, erg.minTouchHeight);
    const padInline = size === "sm" ? ds.space[3] : size === "lg" ? ds.space[5] : ds.space[4];
    const padBlock = size === "sm" ? ds.space[2] : ds.space[3];

    let bg: string = p.accent.solid;
    let hoverBg: string = p.accent.hover;
    let fg: string = p.text.onAccent;
    let borderColor: string | undefined;
    let borderWidth = 0;

    switch (variant) {
        case "secondary":
            bg = p.bg.surfaceSubtle;
            hoverBg = p.bg.surfaceMuted;
            fg = p.text.primary;
            borderColor = p.border.subtle;
            borderWidth = 1;
            break;
        case "tonal":
            bg = p.accent.soft;
            hoverBg = p.accent.border;
            fg = p.accent.text;
            borderColor = p.accent.border;
            borderWidth = 1;
            break;
        case "outline":
            bg = p.bg.surface;
            hoverBg = p.bg.surfaceSubtle;
            fg = p.text.primary;
            borderColor = p.border.strong;
            borderWidth = 1;
            break;
        case "ghost":
            bg = "transparent";
            hoverBg = p.bg.surfaceSubtle;
            fg = p.accent.text;
            break;
        case "danger":
            bg = p.tone.danger.solid;
            hoverBg = p.tone.danger.text;
            fg = "#FFFFFF";
            break;
        default:
            break;
    }

    const contentChildren: RichNode[] = [];
    if (opts.leadingIcon) {
        contentChildren.push(buildVectorIcon(ds, {
            name: opts.leadingIcon,
            size: size === "sm" ? "xs" : "sm",
            color: fg,
            decorative: true,
        }));
    }
    if (opts.children && opts.children.length > 0) {
        contentChildren.push(...opts.children);
    } else if (opts.label !== undefined) {
        contentChildren.push(buildText(ds, {
            text: opts.label,
            variant: "label",
            color: fg,
            maxLines: 1,
            ellipsize: "tail",
        }));
    }
    if (opts.trailingIcon) {
        contentChildren.push(buildVectorIcon(ds, {
            name: opts.trailingIcon,
            size: size === "sm" ? "xs" : "sm",
            color: fg,
            decorative: true,
        }));
    }

    const stateStyle: Record<string, Record<string, unknown>> = {
        pressed: {
            opacity: erg.pressOpacity,
            scaleX: ds.reducedMotion ? 1 : erg.pressScale,
            scaleY: ds.reducedMotion ? 1 : erg.pressScale,
        },
        hovered: {
            backgroundColor: hoverBg,
        },
        focused: {
            borderColor: p.border.focus,
            borderWidth: 2,
        },
        disabled: {
            opacity: 0.45,
        },
    };

    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "button",
        props: {
            stateStyle,
            ...(opts.disabled !== undefined ? { disabled: opts.disabled } : {}),
            ...(typeof opts.label === "string" ? { label: opts.label } : {}),
        },
        ...(opts.events ? { events: opts.events } : {}),
        children: contentChildren,
        style: {
            flexDirection: "row",
            justifyContent: "center",
            alignItems: "center",
            gap: ds.space[2],
            minHeight: sizeMinH,
            minWidth: 44,
            paddingInline: padInline,
            paddingBlock: padBlock,
            borderRadius: ds.buttonRadius,
            backgroundColor: bg,
            ...(borderWidth > 0 && borderColor ? { borderWidth, borderColor } : {}),
            ...(opts.fullWidth ? { width: "100%" } : {}),
            ...(erg.showHoverCursor ? { cursor: "pointer" } : {}),
            ...(opts.style ?? {}),
        },
    };
}

export interface CardProps {
    id?: string;
    variant?: CardVariant;
    padding?: CardPadding;
    radius?: "md" | "lg";
    interactive?: boolean;
    children: RichNode[];
    events?: Record<string, RichEvent>;
    style?: Record<string, RichValue>;
}

export function buildCard(ds: ResolvedDesignSystem, opts: CardProps): RichNode {
    const variant = opts.variant ?? "elevated";
    const padKey = opts.padding ?? "md";
    const pad = padKey === "none" ? 0 : padKey === "sm" ? ds.space[3] : padKey === "lg" ? ds.space[5] : ds.space[4];
    const p = ds.palette;

    const bg = variant === "subtle" ? p.bg.surfaceSubtle : p.bg.surface;
    const borderColor = variant === "outlined" ? p.border.strong : p.border.subtle;
    const shadow = variant === "elevated" ? ds.shadowCss("sm") : undefined;

    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "column",
        ...(opts.interactive ? {
            props: {
                stateStyle: {
                    hovered: { borderColor: p.border.strong },
                    pressed: {
                        opacity: ds.ergonomics.pressOpacity,
                        scaleX: ds.reducedMotion ? 1 : ds.ergonomics.pressScale,
                        scaleY: ds.reducedMotion ? 1 : ds.ergonomics.pressScale,
                    },
                },
            },
        } : {}),
        ...(opts.events ? { events: opts.events } : {}),
        children: opts.children,
        style: {
            padding: pad,
            gap: ds.space[3],
            borderRadius: opts.radius === "md" ? ds.radius.md : ds.cardRadius,
            backgroundColor: bg,
            borderWidth: 1,
            borderColor,
            ...(shadow && shadow !== "none" ? { boxShadow: shadow } : {}),
            ...(opts.interactive && ds.ergonomics.showHoverCursor ? { cursor: "pointer" } : {}),
            ...(opts.style ?? {}),
        },
    };
}

export interface TabItemSpec {
    id: string;
    label: string | RichValue;
    icon?: string;
    content: RichNode;
}

export interface TabsProps {
    id: string;
    tabs: TabItemSpec[];
    activeSignal: string;
    variant?: "segmented" | "underline";
    style?: Record<string, RichValue>;
}

/** Taffy CSS Grid Tabs (`repeat(N, minmax(0, 1fr))`) with unmistakable active indicator. */
export function buildTabs(ds: ResolvedDesignSystem, opts: TabsProps): RichNode {
    const variant = opts.variant ?? ds.defaultTabVariant;
    const p = ds.palette;
    const count = Math.max(1, opts.tabs.length);
    const isSegmented = variant === "segmented";

    const headers: RichNode[] = opts.tabs.map((tab, idx) => {
        const isActiveExpr = { eq: [{ ref: opts.activeSignal }, idx] };
        const activeBg = isSegmented ? p.bg.surfaceElevated : "transparent";
        const activeText = isSegmented ? p.text.primary : p.accent.text;

        const labelChildren: RichNode[] = [];
        if (tab.icon) {
            labelChildren.push(buildVectorIcon(ds, {
                name: tab.icon,
                size: "sm",
                color: p.text.secondary,
                decorative: true,
            }));
        }
        labelChildren.push({
            type: "text",
            text: tab.label,
            props: { maxLines: 1, textOverflow: "ellipsis" },
            style: {
                fontSize: ds.typography.label.fontSize,
                lineHeight: ds.typography.label.lineHeight,
                fontWeight: { expr: { if: [isActiveExpr, 600, 500] } },
                color: { expr: { if: [isActiveExpr, activeText, p.text.secondary] } },
                minWidth: 0,
            },
        });

        return {
            type: "button",
            id: `${opts.id}:tab:${idx}`,
            props: {
                role: "tab",
                label: tab.label,
                selected: { expr: isActiveExpr },
                stateStyle: {
                    hovered: { backgroundColor: isSegmented ? p.bg.surfaceMuted : p.bg.surfaceSubtle },
                    pressed: { opacity: ds.ergonomics.pressOpacity },
                    focused: { borderColor: p.border.focus, borderWidth: 2 },
                },
            },
            events: {
                press: { do: [{ set: opts.activeSignal, value: { lit: idx } }] },
            },
            children: labelChildren,
            style: {
                flexDirection: "row",
                justifyContent: "center",
                alignItems: "center",
                gap: ds.space[1],
                minHeight: Math.max(44, ds.ergonomics.minTouchHeight),
                paddingInline: ds.space[3],
                paddingBlock: ds.space[2],
                borderRadius: isSegmented ? ds.radius.sm : 0,
                backgroundColor: { expr: { if: [isActiveExpr, activeBg, "transparent"] } },
                ...(isSegmented
                    ? {
                        borderWidth: 1,
                        borderColor: { expr: { if: [isActiveExpr, p.border.subtle, "transparent"] } },
                    }
                    : {
                        borderBottomWidth: { expr: { if: [isActiveExpr, 2.5, 0] } },
                        borderColor: { expr: { if: [isActiveExpr, p.accent.solid, "transparent"] } },
                    }),
                ...(ds.ergonomics.showHoverCursor ? { cursor: "pointer" } : {}),
            },
        };
    });

    const panels: RichNode[] = opts.tabs.map((tab, idx) => ({
        when: { eq: [{ ref: opts.activeSignal }, idx] },
        then: {
            type: "column",
            id: `${opts.id}:panel:${idx}`,
            props: { role: "tabpanel", label: tab.label },
            children: [tab.content],
            style: { gap: ds.space[3] },
        },
    }));

    return {
        id: opts.id,
        type: "column",
        style: { gap: ds.space[4], ...(opts.style ?? {}) },
        children: [
            {
                id: `${opts.id}:tablist`,
                type: "row",
                props: { role: "tablist" },
                style: {
                    display: "grid",
                    gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))`,
                    gap: ds.space[1],
                    ...(isSegmented
                        ? {
                            padding: ds.space[1],
                            borderRadius: ds.radius.md,
                            backgroundColor: p.bg.surfaceSubtle,
                            borderWidth: 1,
                            borderColor: p.border.subtle,
                        }
                        : {
                            borderBottomWidth: 1,
                            borderColor: p.border.subtle,
                        }),
                },
                children: headers,
            },
            ...panels,
        ],
    };
}

export interface TextFieldProps {
    id?: string;
    label?: string | RichValue;
    placeholder?: string;
    value?: RichValue;
    helperText?: string | RichValue;
    errorText?: string | RichValue;
    leadingIcon?: string;
    multiline?: boolean;
    disabled?: boolean;
    events?: Record<string, RichEvent>;
    style?: Record<string, RichValue>;
}

export function buildTextField(ds: ResolvedDesignSystem, opts: TextFieldProps): RichNode {
    const p = ds.palette;
    const hasError = Boolean(opts.errorText);
    const children: RichNode[] = [];

    if (opts.label !== undefined) {
        children.push(buildText(ds, {
            text: opts.label,
            variant: "label",
            tone: "secondary",
        }));
    }

    const inputNode: RichNode = {
        ...(opts.id ? { id: `${opts.id}:input` } : {}),
        type: "text-input",
        props: {
            ...(opts.placeholder ? { placeholder: opts.placeholder } : {}),
            ...(opts.value !== undefined ? { value: opts.value } : {}),
            ...(opts.multiline ? { multiline: true } : {}),
            ...(opts.disabled ? { disabled: true } : {}),
            ...(typeof opts.label === "string" ? { label: opts.label } : {}),
            stateStyle: {
                hovered: { borderColor: p.border.strong },
                focused: { borderColor: hasError ? p.tone.danger.solid : p.border.focus, borderWidth: 2 },
                disabled: { opacity: 0.5 },
            },
        },
        ...(opts.events ? { events: opts.events } : {}),
        style: {
            minHeight: Math.max(44, ds.ergonomics.minTouchHeight),
            paddingInline: ds.space[3],
            paddingBlock: ds.space[2],
            borderRadius: ds.radius.sm,
            backgroundColor: p.bg.surface,
            borderWidth: 1,
            borderColor: hasError ? p.tone.danger.solid : p.border.subtle,
            fontSize: ds.typography.body.fontSize,
            lineHeight: ds.typography.body.lineHeight,
            color: p.text.primary,
            width: "100%",
            minWidth: 0,
        },
    };

    if (opts.leadingIcon) {
        children.push({
            type: "row",
            style: {
                display: "grid",
                gridTemplateColumns: "auto minmax(0, 1fr)",
                alignItems: "center",
                gap: ds.space[2],
            },
            children: [
                buildVectorIcon(ds, { name: opts.leadingIcon, size: "sm", tone: "muted", decorative: true }),
                inputNode,
            ],
        });
    } else {
        children.push(inputNode);
    }

    if (opts.errorText !== undefined) {
        children.push(buildText(ds, { text: opts.errorText, variant: "caption", tone: "danger" }));
    } else if (opts.helperText !== undefined) {
        children.push(buildText(ds, { text: opts.helperText, variant: "caption", tone: "muted" }));
    }

    return {
        ...(opts.id ? { id: opts.id } : {}),
        type: "column",
        style: { gap: ds.space[1], ...(opts.style ?? {}) },
        children,
    };
}

export function resolveToneTokens(ds: ResolvedDesignSystem, tone: ToneName) {
    return ds.palette.tone[tone];
}
