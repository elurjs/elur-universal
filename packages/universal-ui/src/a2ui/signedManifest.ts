// packages/universal-ui/src/a2ui/signedManifest.ts
// Level B — Official signed A2UI v1.0 Custom Catalog (`universal-ui/v1`) via src/sdui/customCatalog.ts.
// 100% compliant with A2UI v1.0 `catalogId` extensibility + Ed25519 SignedCatalogManifest + fallbacks.

import {
    catalogManifestSigPayload,
    type CatalogComponentSchema,
    type CatalogRegistry,
    type CustomComponentRenderer,
    type SduiSigner,
    type SignedCatalogManifest,
} from "@elurjs/universal/sdui";
import {
    buildAppBar,
    buildAvatar,
    buildBadge,
    buildButton,
    buildCard,
    buildChip,
    buildEmptyState,
    buildFormGrid,
    buildGrid,
    buildListItem,
    buildNavigationShell,
    buildPage,
    buildProgressBar,
    buildSheetModal,
    buildSkeleton,
    buildSpinner,
    buildSplit,
    buildStatCard,
    buildStatGrid,
    buildSwitch,
    buildToast,
    buildVectorIcon,
    type NavItemSpec,
    type SplitRatio,
} from "../components";
import type { ToneName } from "../tokens/palette";
import { resolveDesignSystem, type DesignSystemOptions } from "../tokens/presets";

export const UNIVERSAL_UI_CATALOG_ID =
    "https://elur.dev/a2ui/catalogs/universal-ui/v1/catalog.json";
export const UNIVERSAL_UI_CATALOG_VERSION = "1.0.0";

const TONE_ENUM = ["neutral", "info", "success", "warning", "danger"];

export const UNIVERSAL_UI_COMPONENT_SCHEMAS: Record<string, CatalogComponentSchema> = {
    ElurPage: {
        name: "ElurPage",
        description: "Elur Forma responsive centered page container (fluid on mobile, maxWidth centered on desktop/web, safe bottom scroll inset)",
        props: {
            maxWidth: { type: "number" },
            paddingInline: { type: "number" },
            paddingBottom: { type: "number" },
            gap: { type: "number" },
        },
        fallback: { type: "column", style: { padding: 16, gap: 16 } },
    },
    ElurGrid: {
        name: "ElurGrid",
        description: "Elur Forma general-purpose responsive Taffy CSS Grid (auto-fit minmax or fixed columns)",
        props: {
            minItemWidth: { type: "number" },
            columns: { type: "number" },
            gap: { type: "number" },
        },
        fallback: { type: "column", style: { gap: 16 } },
    },
    ElurSplit: {
        name: "ElurSplit",
        description: "Elur Forma responsive 2-pane Taffy split layout: stacked 1-column on mobile (<breakpoint), 2-column CSS Grid on tablet/desktop (>=breakpoint)",
        props: {
            ratio: { type: "string", enum: ["50/50", "60/40", "65/35", "sidebar"] },
            breakpoint: { type: "number" },
            viewportSignal: { type: "string" },
            gap: { type: "number" },
        },
        fallback: { type: "column", style: { gap: 16 } },
    },
    ElurChip: {
        name: "ElurChip",
        description: "Compact interactive or informational pill chip with semantic tone",
        props: {
            label: { type: "string" },
            tone: { type: "string", enum: TONE_ENUM },
            variant: { type: "string", enum: ["soft", "solid", "outline"] },
            dot: { type: "boolean" },
            leadingIcon: { type: "string" },
        },
        required: ["label"],
        fallback: { type: "text" },
    },
    ElurSpinner: {
        name: "ElurSpinner",
        description: "Vector loading spinner rendered via canvas arc",
        props: {
            size: { type: "number" },
            label: { type: "string" },
        },
        fallback: { type: "text", text: "…" },
    },
    ElurStatGrid: {
        name: "ElurStatGrid",
        description: "Responsive Taffy CSS Grid (`repeat(auto-fit, minmax(156px, 1fr))`) for KPI cards",
        props: {
            minItemWidth: { type: "number" },
            gap: { type: "number" },
        },
        allowedChildren: ["ElurStatCard", "Card", "ElurCard"],
        fallback: { type: "column", style: { gap: 12 } },
    },
    ElurStatCard: {
        name: "ElurStatCard",
        description: "KPI card with tabular numerals and baseline-aligned unit/delta",
        props: {
            label: { type: "string" },
            value: { type: "string" },
            unit: { type: "string" },
            delta: { type: "string" },
            deltaTone: { type: "string", enum: TONE_ENUM },
            icon: { type: "string" },
        },
        required: ["label", "value"],
        fallback: { type: "column", style: { padding: 16, borderRadius: 12 } },
    },
    ElurListItem: {
        name: "ElurListItem",
        description: "Taffy CSS Grid row (`auto minmax(0, 1fr) auto`) with leading icon, text, badge, and chevron",
        props: {
            overline: { type: "string" },
            title: { type: "string" },
            subtitle: { type: "string" },
            leadingIcon: { type: "string" },
            badgeLabel: { type: "string" },
            badgeTone: { type: "string", enum: TONE_ENUM },
            chevron: { type: "boolean" },
            divider: { type: "boolean" },
        },
        required: ["title"],
        fallback: { type: "row", style: { gap: 12, padding: 12 } },
    },
    ElurBadge: {
        name: "ElurBadge",
        description: "Semantic status badge/pill with soft/solid/outline variants and optional status dot",
        props: {
            label: { type: "string" },
            tone: { type: "string", enum: TONE_ENUM },
            variant: { type: "string", enum: ["soft", "solid", "outline"] },
            dot: { type: "boolean" },
            leadingIcon: { type: "string" },
        },
        required: ["label"],
        fallback: { type: "text" },
    },
    ElurButton: {
        name: "ElurButton",
        description: "Universal button with semantic variants, sizes, vector icons, and native stateStyle",
        props: {
            label: { type: "string" },
            variant: { type: "string", enum: ["primary", "secondary", "tonal", "outline", "ghost", "danger"] },
            size: { type: "string", enum: ["sm", "md", "lg"] },
            leadingIcon: { type: "string" },
            trailingIcon: { type: "string" },
            fullWidth: { type: "boolean" },
        },
        required: ["label"],
        fallback: { type: "button", style: { minHeight: 44, padding: 12 } },
    },
    ElurCard: {
        name: "ElurCard",
        description: "Card surface with elevated/outlined/subtle variants and calibrated borders/shadows",
        props: {
            variant: { type: "string", enum: ["elevated", "outlined", "subtle"] },
            padding: { type: "string", enum: ["none", "sm", "md", "lg"] },
            interactive: { type: "boolean" },
        },
        fallback: { type: "column", style: { padding: 16, borderRadius: 12 } },
    },
    ElurAvatar: {
        name: "ElurAvatar",
        description: "Circular avatar (`aspectRatio: 1`) with image/initials and optional online/busy status dot",
        props: {
            src: { type: "string" },
            initials: { type: "string" },
            size: { type: "string", enum: ["sm", "md", "lg"] },
            status: { type: "string", enum: ["online", "busy", "offline"] },
        },
        fallback: { type: "column", style: { width: 40, height: 40, borderRadius: 9999 } },
    },
    ElurProgress: {
        name: "ElurProgress",
        description: "Linear progress indicator with semantic tone",
        props: {
            value: { type: "number" },
            max: { type: "number" },
            tone: { type: "string", enum: TONE_ENUM },
            label: { type: "string" },
        },
        required: ["value"],
        fallback: { type: "column", style: { height: 6 } },
    },
    ElurSwitch: {
        name: "ElurSwitch",
        description: "Grid-aligned boolean toggle row with label and optional description",
        props: {
            label: { type: "string" },
            description: { type: "string" },
            checked: { type: "boolean" },
            disabled: { type: "boolean" },
        },
        required: ["label"],
        fallback: { type: "switch" },
    },
    ElurAppBar: {
        name: "ElurAppBar",
        description: "Top header bar (`auto minmax(0, 1fr) auto`) with title, subtitle, and leading icon",
        props: {
            title: { type: "string" },
            subtitle: { type: "string" },
            leadingIcon: { type: "string" },
        },
        required: ["title"],
        fallback: { type: "row", style: { minHeight: 56, padding: 12 } },
    },
    ElurEmptyState: {
        name: "ElurEmptyState",
        description: "Centered empty state with vector icon, title, description, and optional CTA",
        props: {
            icon: { type: "string" },
            title: { type: "string" },
            description: { type: "string" },
            actionLabel: { type: "string" },
        },
        required: ["title"],
        fallback: { type: "column", style: { padding: 24, gap: 8 } },
    },
    ElurSkeleton: {
        name: "ElurSkeleton",
        description: "Loading placeholder box/circle/text with zero CLS via aspectRatio",
        props: {
            variant: { type: "string", enum: ["text", "rect", "circle"] },
            height: { type: "number" },
            aspectRatio: { type: "number" },
            lines: { type: "number" },
        },
        fallback: { type: "column", style: { height: 48 } },
    },
    ElurToast: {
        name: "ElurToast",
        description: "Non-blocking floating status toast with semantic accent edge",
        props: {
            message: { type: "string" },
            tone: { type: "string", enum: TONE_ENUM },
            actionLabel: { type: "string" },
        },
        required: ["message"],
        fallback: { type: "row", style: { padding: 12 } },
    },
    ElurFormGrid: {
        name: "ElurFormGrid",
        description: "Responsive Taffy CSS Grid container for form fields",
        props: {
            minFieldWidth: { type: "number" },
            gap: { type: "number" },
        },
        fallback: { type: "column", style: { gap: 16 } },
    },
    ElurNavigationShell: {
        name: "ElurNavigationShell",
        description: "Elur Forma responsive shell: BottomNav on mobile (<840) and Taffy Grid 240px Sidebar on tablet/desktop (>=840)",
        props: {
            items: { type: "array", description: "Navigation items [{ id, label, icon }]" },
            activeSignal: { type: "string", description: "Signal name storing active tab index" },
            viewportSignal: { type: "string", description: "Viewport width signal name (default vw)" },
        },
        required: ["items", "activeSignal"],
        fallback: { type: "column", style: { flex: 1 } },
    },
    ElurSheetModal: {
        name: "ElurSheetModal",
        description: "Accessible dialog/sheet modal overlay bound to a boolean signal",
        props: {
            title: { type: "string" },
            openSignal: { type: "string", description: "Boolean signal name controlling visibility" },
        },
        required: ["title", "openSignal"],
        fallback: { type: "column", style: { padding: 16 } },
    },
    ElurIcon: {
        name: "ElurIcon",
        description: "Crisp 24x24 geometric vector icon from @elurjs/universal-ui/icons",
        props: {
            name: { type: "string" },
            size: { type: "string", enum: ["xs", "sm", "md", "lg"] },
            tone: { type: "string", enum: ["primary", "secondary", "muted", "accent", "success", "warning", "danger"] },
        },
        required: ["name"],
        fallback: { type: "text", text: "◆" },
    },
};

/** Builds an unsigned `SignedCatalogManifest` for `universal-ui/v1`. */
export function createUniversalUiCatalogManifest(opts?: {
    aud?: string;
}): SignedCatalogManifest {
    return {
        version: 1,
        catalogId: UNIVERSAL_UI_CATALOG_ID,
        catalogVersion: UNIVERSAL_UI_CATALOG_VERSION,
        ...(opts?.aud ? { aud: opts.aud } : {}),
        components: UNIVERSAL_UI_COMPONENT_SCHEMAS,
    };
}

/** Signs the official `universal-ui/v1` catalog manifest with Ed25519 (ADR-0233). */
export async function signUniversalUiCatalogManifest(
    signer: SduiSigner,
    opts?: { aud?: string },
): Promise<SignedCatalogManifest> {
    const manifest = createUniversalUiCatalogManifest(opts);
    const sig = await signer.sign(catalogManifestSigPayload(manifest));
    return { ...manifest, sig };
}

/** Registers all `universal-ui/v1` components and renderers in an A2UI `CatalogRegistry`. */
export function registerUniversalUiCatalog(
    registry: CatalogRegistry,
    dsOpts: DesignSystemOptions = {},
): void {
    const ds = resolveDesignSystem(dsOpts);
    const renderers: Record<string, CustomComponentRenderer> = {
        ElurPage: (p, children) => buildPage(ds, {
            maxWidth: typeof p.maxWidth === "number" ? p.maxWidth : undefined,
            paddingInline: typeof p.paddingInline === "number" ? p.paddingInline : undefined,
            paddingBottom: typeof p.paddingBottom === "number" ? p.paddingBottom : undefined,
            gap: typeof p.gap === "number" ? p.gap : undefined,
            children,
        }),
        ElurGrid: (p, children) => buildGrid(ds, {
            minItemWidth: typeof p.minItemWidth === "number" ? p.minItemWidth : undefined,
            columns: typeof p.columns === "number" ? p.columns : undefined,
            gap: typeof p.gap === "number" ? p.gap : undefined,
            children,
        }),
        ElurSplit: (p, children) => buildSplit(ds, {
            ratio: (typeof p.ratio === "string" ? p.ratio : "60/40") as SplitRatio,
            breakpoint: typeof p.breakpoint === "number" ? p.breakpoint : undefined,
            viewportSignal: typeof p.viewportSignal === "string" ? p.viewportSignal : undefined,
            gap: typeof p.gap === "number" ? p.gap : undefined,
            primary: children[0] ?? { type: "column", children: [] },
            secondary: children[1] ?? { type: "column", children: [] },
        }),
        ElurChip: (p) => buildChip(ds, {
            label: p.label ?? "",
            tone: (typeof p.tone === "string" ? p.tone : "neutral") as ToneName,
            variant: (typeof p.variant === "string" ? p.variant : "soft") as "soft" | "solid" | "outline",
            dot: p.dot === true,
            leadingIcon: typeof p.leadingIcon === "string" ? p.leadingIcon : undefined,
        }),
        ElurSpinner: (p) => buildSpinner(ds, {
            size: typeof p.size === "number" ? p.size : undefined,
            label: typeof p.label === "string" ? p.label : undefined,
        }),
        ElurStatGrid: (p, children) => buildStatGrid(ds, {
            minItemWidth: typeof p.minItemWidth === "number" ? p.minItemWidth : undefined,
            gap: typeof p.gap === "number" ? p.gap : undefined,
            children,
        }),
        ElurStatCard: (p) => buildStatCard(ds, {
            label: p.label ?? "",
            value: p.value ?? "",
            unit: p.unit !== undefined ? p.unit : undefined,
            delta: p.delta !== undefined ? p.delta : undefined,
            deltaTone: (typeof p.deltaTone === "string" ? p.deltaTone : undefined) as ToneName | undefined,
            icon: typeof p.icon === "string" ? p.icon : undefined,
        }),
        ElurListItem: (p) => buildListItem(ds, {
            overline: p.overline !== undefined ? p.overline : undefined,
            title: p.title ?? "",
            subtitle: p.subtitle !== undefined ? p.subtitle : undefined,
            leadingIcon: typeof p.leadingIcon === "string" ? p.leadingIcon : undefined,
            badgeLabel: p.badgeLabel !== undefined ? p.badgeLabel : undefined,
            badgeTone: (typeof p.badgeTone === "string" ? p.badgeTone : undefined) as ToneName | undefined,
            chevron: p.chevron === true,
            divider: p.divider === true,
        }),
        ElurBadge: (p) => buildBadge(ds, {
            label: p.label ?? "",
            tone: (typeof p.tone === "string" ? p.tone : "neutral") as ToneName,
            variant: (typeof p.variant === "string" ? p.variant : "soft") as "soft" | "solid" | "outline",
            dot: p.dot === true,
            leadingIcon: typeof p.leadingIcon === "string" ? p.leadingIcon : undefined,
        }),
        ElurButton: (p, children) => buildButton(ds, {
            label: p.label !== undefined ? p.label : undefined,
            children: children.length > 0 ? children : undefined,
            variant: (typeof p.variant === "string" ? p.variant : "primary") as
                "primary" | "secondary" | "tonal" | "outline" | "ghost" | "danger",
            size: (typeof p.size === "string" ? p.size : "md") as "sm" | "md" | "lg",
            leadingIcon: typeof p.leadingIcon === "string" ? p.leadingIcon : undefined,
            trailingIcon: typeof p.trailingIcon === "string" ? p.trailingIcon : undefined,
            fullWidth: p.fullWidth === true,
        }),
        ElurCard: (p, children) => buildCard(ds, {
            variant: (typeof p.variant === "string" ? p.variant : "elevated") as "elevated" | "outlined" | "subtle",
            padding: (typeof p.padding === "string" ? p.padding : "md") as "none" | "sm" | "md" | "lg",
            interactive: p.interactive === true,
            children,
        }),
        ElurAvatar: (p) => buildAvatar(ds, {
            src: typeof p.src === "string" ? p.src : undefined,
            initials: typeof p.initials === "string" ? p.initials : undefined,
            size: (typeof p.size === "string" ? p.size : "md") as "sm" | "md" | "lg",
            status: (typeof p.status === "string" ? p.status : undefined) as "online" | "busy" | "offline" | undefined,
        }),
        ElurProgress: (p) => buildProgressBar(ds, {
            value: typeof p.value === "number" ? p.value : 0,
            max: typeof p.max === "number" ? p.max : 100,
            tone: (typeof p.tone === "string" ? p.tone : undefined) as ToneName | undefined,
            label: typeof p.label === "string" ? p.label : undefined,
        }),
        ElurSwitch: (p) => buildSwitch(ds, {
            label: String(p.label ?? ""),
            description: typeof p.description === "string" ? p.description : undefined,
            checked: p.checked === true,
            disabled: p.disabled === true,
        }),
        ElurAppBar: (p) => buildAppBar(ds, {
            title: String(p.title ?? ""),
            subtitle: typeof p.subtitle === "string" ? p.subtitle : undefined,
            leadingIcon: typeof p.leadingIcon === "string" ? p.leadingIcon : undefined,
        }),
        ElurEmptyState: (p) => buildEmptyState(ds, {
            icon: typeof p.icon === "string" ? p.icon : undefined,
            title: String(p.title ?? ""),
            description: typeof p.description === "string" ? p.description : undefined,
            actionLabel: typeof p.actionLabel === "string" ? p.actionLabel : undefined,
        }),
        ElurSkeleton: (p) => buildSkeleton(ds, {
            variant: (typeof p.variant === "string" ? p.variant : "rect") as "text" | "rect" | "circle",
            height: typeof p.height === "number" ? p.height : undefined,
            aspectRatio: typeof p.aspectRatio === "number" ? p.aspectRatio : undefined,
            lines: typeof p.lines === "number" ? p.lines : undefined,
        }),
        ElurToast: (p) => buildToast(ds, {
            message: String(p.message ?? ""),
            tone: (typeof p.tone === "string" ? p.tone : "info") as ToneName,
            actionLabel: typeof p.actionLabel === "string" ? p.actionLabel : undefined,
        }),
        ElurFormGrid: (p, children) => buildFormGrid(ds, {
            minFieldWidth: typeof p.minFieldWidth === "number" ? p.minFieldWidth : undefined,
            gap: typeof p.gap === "number" ? p.gap : undefined,
            children,
        }),
        ElurNavigationShell: (p, children) => {
            const rawItems = Array.isArray(p.items) ? p.items : [];
            const items: NavItemSpec[] = rawItems.map((it, idx) => {
                const o = (it && typeof it === "object" ? it : {}) as Record<string, unknown>;
                return {
                    id: typeof o.id === "string" ? o.id : `nav-${idx}`,
                    label: typeof o.label === "string" ? o.label : `Item ${idx + 1}`,
                    icon: typeof o.icon === "string" ? o.icon : "home",
                };
            });
            return buildNavigationShell(ds, {
                id: typeof p.id === "string" ? p.id : "elur-nav-shell",
                items: items.length > 0 ? items : [{ id: "home", label: "Inicio", icon: "home" }],
                activeSignal: typeof p.activeSignal === "string" ? p.activeSignal : "navTab",
                viewportSignal: typeof p.viewportSignal === "string" ? p.viewportSignal : undefined,
                content: children.length === 1
                    ? children[0]
                    : { type: "column", style: { flex: 1, gap: ds.space[4] }, children },
            });
        },
        ElurSheetModal: (p, children) => buildSheetModal(ds, {
            id: typeof p.id === "string" ? p.id : "elur-sheet-modal",
            title: String(p.title ?? ""),
            openSignal: typeof p.openSignal === "string" ? p.openSignal : "modalOpen",
            content: children.length === 1
                ? children[0]
                : { type: "column", style: { gap: ds.space[3] }, children },
        }),
        ElurIcon: (p) => buildVectorIcon(ds, {
            name: String(p.name ?? "info"),
            size: (typeof p.size === "string" ? p.size : "md") as "xs" | "sm" | "md" | "lg",
            tone: (typeof p.tone === "string" ? p.tone : "primary") as
                "primary" | "secondary" | "muted" | "accent" | "success" | "warning" | "danger",
        }),
    };

    registry.registerManifest(createUniversalUiCatalogManifest());
    for (const [name, schema] of Object.entries(UNIVERSAL_UI_COMPONENT_SCHEMAS)) {
        registry.registerComponent(UNIVERSAL_UI_CATALOG_ID, schema, renderers[name]);
    }
}
