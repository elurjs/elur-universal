// packages/universal-ui/src/a2ui/designAdapter.ts
// Level A — Non-invasive visual presentation layer over Google's standard A2UI v0.9/v1.0.
// Never mutates the A2UI wire protocol or Google's basic catalog: enhances lowered RichNodes
// with @elurjs/universal-ui tokens, Taffy CSS Grid Tabs, active indicators, vector icons, and stateStyle.

import type { A2uiDesignAdapter, A2uiDesignAdapterContext, RichNode } from "@elurjs/universal/sdui";
import { buildVectorIcon } from "../components/base";
import { resolveA2uiVectorIcon } from "../icons/a2uiMap";
import {
    resolveDesignSystem, type DesignSystemOptions, type ResolvedDesignSystem,
} from "../tokens/presets";

function asObj(v: unknown): Record<string, unknown> {
    return v && typeof v === "object" && !Array.isArray(v)
        ? { ...(v as Record<string, unknown>) }
        : {};
}

function enhanceTabs(node: RichNode, ds: ResolvedDesignSystem): RichNode {
    const p = ds.palette;
    const isSegmented = ds.defaultTabVariant === "segmented";
    const children = node.children ?? [];
    if (children.length === 0) return node;
    const tablist = children[0];
    if (!tablist || tablist.props?.role !== "tablist") return node;

    const headers = tablist.children ?? [];
    const count = Math.max(1, headers.length);

    const enhancedHeaders: RichNode[] = headers.map((tabBtn) => {
        const selProp = tabBtn.props?.selected as { expr?: unknown } | undefined;
        const isActiveExpr = selProp?.expr;
        const activeBg = isSegmented ? p.bg.surfaceElevated : "transparent";
        const activeText = isSegmented ? p.text.primary : p.accent.text;

        const btnChildren = (tabBtn.children ?? []).map((ch) => {
            if (ch.type !== "text") return ch;
            return {
                ...ch,
                props: { ...(ch.props ?? {}), maxLines: 1, textOverflow: "ellipsis" },
                style: {
                    ...asObj(ch.style),
                    fontSize: ds.typography.label.fontSize,
                    lineHeight: ds.typography.label.lineHeight,
                    fontWeight: isActiveExpr ? { expr: { if: [isActiveExpr, 600, 500] } } : 600,
                    color: isActiveExpr ? { expr: { if: [isActiveExpr, activeText, p.text.secondary] } } : activeText,
                    minWidth: 0,
                },
            };
        });

        return {
            ...tabBtn,
            props: {
                ...(tabBtn.props ?? {}),
                stateStyle: {
                    hovered: { backgroundColor: isSegmented ? p.bg.surfaceMuted : p.bg.surfaceSubtle },
                    pressed: { opacity: ds.ergonomics.pressOpacity },
                    focused: { borderColor: p.border.focus, borderWidth: 2 },
                },
            },
            children: btnChildren,
            style: {
                ...asObj(tabBtn.style),
                flexDirection: "row",
                justifyContent: "center",
                alignItems: "center",
                minHeight: Math.max(44, ds.ergonomics.minTouchHeight),
                paddingInline: ds.space[3],
                paddingBlock: ds.space[2],
                borderRadius: isSegmented ? ds.radius.sm : 0,
                ...(isActiveExpr
                    ? {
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
                    }
                    : {}),
                ...(ds.ergonomics.showHoverCursor ? { cursor: "pointer" } : {}),
            },
        };
    });

    const enhancedTablist: RichNode = {
        ...tablist,
        style: {
            ...asObj(tablist.style),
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
        children: enhancedHeaders,
    };

    return {
        ...node,
        style: { ...asObj(node.style), gap: ds.space[4] },
        children: [enhancedTablist, ...children.slice(1)],
    };
}

function enhanceButton(
    node: RichNode,
    ds: ResolvedDesignSystem,
    ctx: A2uiDesignAdapterContext,
): RichNode {
    const p = ds.palette;
    const erg = ds.ergonomics;
    const variant = String(ctx.raw.variant ?? "primary");
    const isSecondary = variant === "borderless" || variant === "secondary" || variant === "ghost";
    const bg = variant === "borderless" || variant === "ghost"
        ? "transparent"
        : variant === "secondary"
            ? p.accent.soft
            : p.accent.solid;
    const hoverBg = isSecondary ? p.bg.surfaceSubtle : p.accent.hover;
    const fg = isSecondary ? p.accent.text : p.text.onAccent;

    const tintChildren = (nodes: RichNode[]): RichNode[] =>
        nodes.map((ch) => {
            if (ch.type === "text") {
                return {
                    ...ch,
                    style: {
                        ...asObj(ch.style),
                        fontSize: ds.typography.label.fontSize,
                        lineHeight: ds.typography.label.lineHeight,
                        fontWeight: 600,
                        color: fg,
                    },
                };
            }
            if (ch.children) return { ...ch, children: tintChildren(ch.children) };
            return ch;
        });

    return {
        ...node,
        props: {
            ...(node.props ?? {}),
            stateStyle: {
                pressed: {
                    opacity: erg.pressOpacity,
                    scaleX: ds.reducedMotion ? 1 : erg.pressScale,
                    scaleY: ds.reducedMotion ? 1 : erg.pressScale,
                },
                hovered: { backgroundColor: hoverBg },
                focused: { borderColor: p.border.focus, borderWidth: 2 },
                disabled: { opacity: 0.45 },
            },
        },
        ...(node.children ? { children: tintChildren(node.children) } : {}),
        style: {
            ...asObj(node.style),
            minHeight: Math.max(44, erg.minTouchHeight),
            paddingInline: ds.space[3],
            paddingBlock: ds.space[2],
            borderRadius: ds.buttonRadius,
            backgroundColor: bg,
            ...(variant === "secondary" ? { borderWidth: 1, borderColor: p.accent.border } : {}),
            ...(erg.showHoverCursor ? { cursor: "pointer" } : {}),
        },
    };
}

function enhanceCard(node: RichNode, ds: ResolvedDesignSystem): RichNode {
    const p = ds.palette;
    const shadow = ds.shadowCss("sm");
    return {
        ...node,
        style: {
            ...asObj(node.style),
            padding: ds.space[4],
            gap: ds.space[3],
            borderRadius: ds.cardRadius,
            backgroundColor: p.bg.surface,
            borderWidth: 1,
            borderColor: p.border.subtle,
            ...(shadow !== "none" ? { boxShadow: shadow } : {}),
        },
    };
}

function enhanceText(
    node: RichNode,
    ds: ResolvedDesignSystem,
    ctx: A2uiDesignAdapterContext,
): RichNode {
    const rawVar = String(ctx.raw.variant ?? "body");
    const roleMap: Record<string, keyof typeof ds.typography> = {
        h1: "h1",
        h2: "h2",
        h3: "h3",
        h4: "title",
        h5: "label",
        body: "body",
        caption: "caption",
    };
    const role = roleMap[rawVar] ?? "body";
    const spec = ds.typography[role];
    const st = asObj(node.style);

    return {
        ...node,
        style: {
            ...st,
            fontSize: spec.fontSize,
            lineHeight: spec.lineHeight,
            fontWeight: spec.fontWeight,
            ...(spec.letterSpacing !== 0 ? { letterSpacing: spec.letterSpacing } : {}),
            color: rawVar === "caption" ? ds.palette.text.secondary : ds.palette.text.primary,
            minWidth: 0,
        },
    };
}

function enhanceTextField(node: RichNode, ds: ResolvedDesignSystem): RichNode {
    const p = ds.palette;
    return {
        ...node,
        props: {
            ...(node.props ?? {}),
            stateStyle: {
                hovered: { borderColor: p.border.strong },
                focused: { borderColor: p.border.focus, borderWidth: 2 },
                disabled: { opacity: 0.5 },
            },
        },
        style: {
            ...asObj(node.style),
            minHeight: Math.max(44, ds.ergonomics.minTouchHeight),
            paddingInline: ds.space[3],
            paddingBlock: ds.space[2],
            borderRadius: ds.radius.sm,
            backgroundColor: p.bg.surface,
            borderWidth: 1,
            borderColor: p.border.subtle,
            color: p.text.primary,
            fontSize: ds.typography.body.fontSize,
            lineHeight: ds.typography.body.lineHeight,
        },
    };
}

/** Creates a non-invasive A2UI design adapter powered by `@elurjs/universal-ui`. */
export function createUniversalUiDesignAdapter(
    opts: DesignSystemOptions = {},
): A2uiDesignAdapter {
    const resolveFor = (ctx?: A2uiDesignAdapterContext): ResolvedDesignSystem =>
        resolveDesignSystem({
            ...opts,
            mode: opts.mode ?? (ctx?.theme.dark ? "dark" : "light"),
            accentColor: opts.accentColor ?? ctx?.theme.primaryColor,
        });

    return {
        resolveIcon(icon, iconOpts) {
            const ds = resolveFor();
            if (typeof icon === "string") {
                const paths = resolveA2uiVectorIcon(icon);
                if (!paths) return null;
                return buildVectorIcon(ds, {
                    id: iconOpts.id,
                    name: icon,
                    paths,
                    size: iconOpts.size ?? 20,
                    color: iconOpts.color ?? ds.palette.text.primary,
                    label: iconOpts.label ?? icon,
                });
            }
            return buildVectorIcon(ds, {
                id: iconOpts.id,
                name: "svg",
                paths: [icon.svgPath],
                size: iconOpts.size ?? 20,
                color: iconOpts.color ?? ds.palette.text.primary,
                label: iconOpts.label ?? "icon",
            });
        },

        enhanceNode(node, ctx) {
            const ds = resolveFor(ctx);
            let out = node;
            switch (ctx.component) {
                case "Tabs":
                    out = enhanceTabs(out, ds);
                    break;
                case "Button":
                    out = enhanceButton(out, ds, ctx);
                    break;
                case "Card":
                    out = enhanceCard(out, ds);
                    break;
                case "Text":
                    out = enhanceText(out, ds, ctx);
                    break;
                case "TextField":
                case "DateTimeInput":
                    out = enhanceTextField(out, ds);
                    break;
                case "Divider":
                    out = {
                        ...out,
                        style: {
                            ...asObj(out.style),
                            backgroundColor: ds.palette.border.subtle,
                        },
                    };
                    break;
                default:
                    break;
            }
            if (ctx.isRoot) {
                const st = asObj(out.style);
                const padBottom = ds.ergonomics.isTouchPrimary ? 72 : 40;
                const finalPadBottom = typeof st.paddingBottom === "number"
                    ? Math.max(st.paddingBottom, padBottom)
                    : padBottom;
                const maxW = typeof st.maxWidth === "number" ? st.maxWidth : 1040;
                const canvasBg = (typeof st.backgroundColor === "string" && st.backgroundColor)
                    ? st.backgroundColor
                    : ds.palette.bg.canvas;

                if (out.type === "scroll-view" && Array.isArray(out.children) && out.children.length > 0) {
                    const firstChildSt = out.children.length === 1 ? asObj(out.children[0]?.style) : {};
                    const childIsPage = typeof firstChildSt.maxWidth === "number";
                    const wrappedChildren: RichNode[] = childIsPage
                        ? out.children
                        : [
                            {
                                id: `${ctx.componentId}:forma-container`,
                                type: "column",
                                style: {
                                    width: "100%",
                                    maxWidth: maxW,
                                    alignSelf: "center",
                                    paddingInline: ds.space[4],
                                    paddingTop: ds.space[4],
                                    paddingBottom: finalPadBottom,
                                    gap: typeof st.gap === "number" ? st.gap : ds.space[4],
                                },
                                children: out.children,
                            },
                        ];
                    out = {
                        ...out,
                        children: wrappedChildren,
                        style: {
                            flex: 1,
                            width: "100%",
                            alignItems: "center",
                            backgroundColor: canvasBg,
                            ...st,
                            padding: 0,
                            paddingInline: 0,
                            paddingBottom: childIsPage ? 0 : finalPadBottom,
                        },
                    };
                } else if (Array.isArray(out.children) && out.children.length > 0) {
                    const innerSt = { ...st };
                    delete innerSt.backgroundColor;
                    delete innerSt.flex;
                    out = {
                        ...out,
                        children: [
                            {
                                id: `${ctx.componentId}:forma-container`,
                                type: "column",
                                style: {
                                    width: "100%",
                                    maxWidth: maxW,
                                    alignSelf: "center",
                                    paddingInline: ds.space[4],
                                    paddingTop: ds.space[4],
                                    gap: ds.space[4],
                                    ...innerSt,
                                    paddingBottom: finalPadBottom,
                                },
                                children: out.children,
                            },
                        ],
                        style: {
                            width: "100%",
                            flex: 1,
                            alignItems: "center",
                            backgroundColor: canvasBg,
                        },
                    };
                } else {
                    out = {
                        ...out,
                        style: {
                            width: "100%",
                            maxWidth: maxW,
                            alignSelf: "center",
                            backgroundColor: canvasBg,
                            paddingInline: ds.space[4],
                            paddingTop: ds.space[4],
                            gap: ds.space[4],
                            ...st,
                            paddingBottom: finalPadBottom,
                        },
                    };
                }
            }
            return out;
        },
    };
}
