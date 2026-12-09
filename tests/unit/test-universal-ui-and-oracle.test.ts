import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
    A2UI_COMPONENTS,
    a11yRules,
    computeDesignScore,
    createA2uiRenderer,
    createCatalogRegistry,
    createWasmOracle,
    designRules,
    estimateTextWidth,
    irToOracleInput,
    layoutRules,
    mountEnvelope,
    runExtendedOracleChecks,
    safeAreaRules,
    verifyCatalogManifest,
    type SduiEnvelope,
} from "../../src/sdui";
import { createSduiGateway } from "../../packages/sdui-server/src/gateway";
import { createWebCryptoSigner, createWebCryptoVerifier } from "../../packages/sdui-server/src/signers";
import {
    buildAppBar,
    buildAvatar,
    buildBadge,
    buildButton,
    buildCard,
    buildEmptyState,
    buildFormGrid,
    buildGrid,
    buildListItem,
    buildNavigationShell,
    buildPage,
    buildPageContainer,
    buildProgressBar,
    buildSheetModal,
    buildSkeleton,
    buildSpinner,
    buildSplit,
    buildStatCard,
    buildStatGrid,
    buildSwitch,
    buildTabs,
    buildText,
    buildTextField,
    buildToast,
    buildVectorIcon,
    DESIGN_ENGINE_NAME,
    createPalette,
    createUniversalUiCatalogManifest,
    createUniversalUiDesignAdapter,
    DARK_PALETTE,
    deriveAccentTokens,
    getPlatformErgonomics,
    LIGHT_PALETTE,
    listVectorIcons,
    registerUniversalUiCatalog,
    resolveDesignSystem,
    signUniversalUiCatalogManifest,
    UNIVERSAL_UI_CATALOG_ID,
    wcagContrastRatio,
} from "../../packages/universal-ui/src";

const WASM_PATH = join(
    process.cwd(),
    "native/layout-oracle/prebuilt/wasm/layout_oracle.wasm",
);

async function loadTaffyOracle() {
    const bytes = readFileSync(WASM_PATH);
    return createWasmOracle(bytes);
}

describe("@elurjs/universal-ui — tokens, ergonomics & WCAG AA", () => {
    it("guarantees WCAG AA text contrast across light and dark palettes", () => {
        for (const pal of [LIGHT_PALETTE, DARK_PALETTE]) {
            expect(wcagContrastRatio(pal.text.primary, pal.bg.surface)!).toBeGreaterThanOrEqual(4.5);
            expect(wcagContrastRatio(pal.text.secondary, pal.bg.surface)!).toBeGreaterThanOrEqual(4.5);
            expect(wcagContrastRatio(pal.text.onAccent, pal.accent.solid)!).toBeGreaterThanOrEqual(4.5);
            expect(wcagContrastRatio(pal.accent.text, pal.bg.surface)!).toBeGreaterThanOrEqual(4.5);
            for (const tone of Object.values(pal.tone)) {
                expect(wcagContrastRatio(tone.text, pal.bg.surface)!).toBeGreaterThanOrEqual(4.5);
            }
        }
    });

    it("derives accessible brand accents for arbitrary colors in light and dark modes", () => {
        for (const hex of ["#0F766E", "#7C3AED", "#FACC15", "#111827"]) {
            for (const mode of ["light", "dark"] as const) {
                const pal = createPalette(mode, hex);
                const onAccentCr = wcagContrastRatio(pal.accent.onAccent, pal.accent.solid)!;
                expect(onAccentCr).toBeGreaterThanOrEqual(4.5);
                const textCr = wcagContrastRatio(pal.accent.text, pal.bg.surface)!;
                expect(textCr).toBeGreaterThanOrEqual(4.5);
            }
        }
        const derived = deriveAccentTokens("#2563EB", "light");
        expect(derived.solid).toBe("#2563EB");
        expect(derived.onAccent).toBe("#FFFFFF");
    });

    it("provides platform-specific ergonomics for all 5 targets and supports elur/adaptive presets", () => {
        const ios = getPlatformErgonomics("ios");
        const android = getPlatformErgonomics("android");
        const web = getPlatformErgonomics("web");
        const linux = getPlatformErgonomics("linux");
        const win = getPlatformErgonomics("windows");

        expect(ios.minTouchHeight).toBe(44);
        expect(ios.defaultSafeArea.top).toBe(59);
        expect(android.minTouchHeight).toBe(48);
        expect(web.showHoverCursor).toBe(true);
        expect(linux.showHoverCursor).toBe(true);
        expect(win.defaultButtonRadiusAdaptive).toBe(6);

        const elurDs = resolveDesignSystem({ platform: "android", preset: "elur" });
        const adaptiveAndroid = resolveDesignSystem({ platform: "android", preset: "adaptive" });
        expect(elurDs.defaultTabVariant).toBe("segmented");
        expect(adaptiveAndroid.defaultTabVariant).toBe("underline");
        expect(adaptiveAndroid.buttonRadius).toBe(20);
        expect(listVectorIcons().length).toBeGreaterThanOrEqual(70);
    });

    it("emits fontVariant tabular-nums from typography tokens and explicit opts (ADR-0244)", () => {
        const ds = resolveDesignSystem({ platform: "android" });

        // Tokens con tabularNums en la escala (display/caption/mono) lo
        // emiten sin opt; body no.
        const caption = buildText(ds, { text: "12", variant: "caption" });
        expect((caption.style as Record<string, unknown>).fontVariant).toBe("tabular-nums");
        const mono = buildText(ds, { text: "12", variant: "mono" });
        expect((mono.style as Record<string, unknown>).fontVariant).toBe("tabular-nums");
        const body = buildText(ds, { text: "12", variant: "body" });
        expect((body.style as Record<string, unknown>).fontVariant).toBeUndefined();

        // El opt explícito gana al token en ambas direcciones.
        const forced = buildText(ds, { text: "12", variant: "body", tabularNums: true });
        expect((forced.style as Record<string, unknown>).fontVariant).toBe("tabular-nums");
        const suppressed = buildText(ds, { text: "12", variant: "caption", tabularNums: false });
        expect((suppressed.style as Record<string, unknown>).fontVariant).toBeUndefined();

        // StatCard pide tabularNums en la cifra del KPI — el estilo
        // llega al nodo de texto del valor.
        const stat = buildStatCard(ds, { label: "Activas", value: "128" });
        const texts: Record<string, unknown>[] = [];
        const walk = (n: Record<string, unknown>) => {
            if (n.type === "text") texts.push(n);
            for (const c of (n.children as Record<string, unknown>[]) ?? []) walk(c);
        };
        walk(stat as unknown as Record<string, unknown>);
        expect(texts.some((t) => ((t.style as Record<string, unknown>) ?? {}).fontVariant === "tabular-nums")).toBe(true);

        // El oráculo mide tabular cuando el estilo lo declara: los
        // dígitos pasan al avance uniforme 0.58 (1 tan ancho como 0).
        const tabularDigits = estimateTextWidth("11111", 16, 400, 0, true);
        const proportionalDigits = estimateTextWidth("11111", 16, 400, 0, false);
        expect(tabularDigits).toBeGreaterThan(proportionalDigits);
        expect(estimateTextWidth("11111", 16, 400, 0, true))
            .toBeCloseTo(estimateTextWidth("00000", 16, 400, 0, true), 5);
    });
});

describe("@elurjs/universal-ui — non-invasive A2UI v1.0 adapter & signed catalog", () => {
    it("leaves Google A2UI_COMPONENTS untouched (16 standard components) while visually elevating standard surfaces", async () => {
        expect(A2UI_COMPONENTS).toHaveLength(16);

        const msgs = [
            {
                version: "1.0",
                createSurface: {
                    surfaceId: "home",
                    catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
                    theme: { primaryColor: "#2563EB" },
                },
            },
            {
                version: "1.0",
                updateComponents: {
                    surfaceId: "home",
                    components: [
                        { id: "root", component: "Column", children: ["tabs", "camIcon", "cta"] },
                        {
                            id: "tabs",
                            component: "Tabs",
                            tabs: [
                                { title: "Tablero", child: "p0" },
                                { title: "Permisos", child: "p1" },
                            ],
                        },
                        { id: "p0", component: "Card", child: "p0txt" },
                        { id: "p0txt", component: "Text", text: "Resumen operativo", variant: "h2" },
                        { id: "p1", component: "Text", text: "Hardware" },
                        { id: "camIcon", component: "Icon", name: "camera" },
                        { id: "cta", component: "Button", child: "ctaTxt", action: { event: { name: "go" } } },
                        { id: "ctaTxt", component: "Text", text: "Continuar" },
                    ],
                },
            },
        ];

        // Plain A2UI without adapter flags missing tab active visual distinction
        const oracle = await loadTaffyOracle();
        const plain = createA2uiRenderer();
        for (const m of msgs) plain.apply(m);
        const plainEnv = plain.envelope("home")!;
        const plainMounted = mountEnvelope(plainEnv, {}, { mode: "static" });
        const plainInput = irToOracleInput(plainMounted.document.root, plainMounted.signals, { w: 390, h: 844 });
        const plainRects = oracle.evalRects(plainInput.lines.join("\n"));
        const plainDesign = designRules(plainInput.nodes, plainRects, { w: 390, h: 844 });
        expect(plainDesign.some((d) => d.rule === "sdui.design.tab-active-distinction")).toBe(true);

        // With non-invasive Universal UI adapter: Taffy Grid Tabs with active indicator + real vector Icon
        const adapted = createA2uiRenderer({
            designAdapter: createUniversalUiDesignAdapter({ mode: "light", platform: "ios" }),
        });
        for (const m of msgs) adapted.apply(m);
        const adaptedEnv = adapted.envelope("home")!;
        const adaptedMounted = mountEnvelope(adaptedEnv, {}, { mode: "static" });
        const adaptedInput = irToOracleInput(adaptedMounted.document.root, adaptedMounted.signals, { w: 390, h: 844 }, {
            includeContentSize: true,
        });
        const adaptedRects = oracle.evalRects(adaptedInput.lines.join("\n"));
        const adaptedDesign = designRules(adaptedInput.nodes, adaptedRects, { w: 390, h: 844 });
        expect(adaptedDesign.some((d) => d.rule === "sdui.design.tab-active-distinction")).toBe(false);

        const iconNode = adaptedInput.nodes.find((n) => n.id === "camIcon");
        expect(iconNode?.type).toBe("canvas");
        const tablist = adaptedInput.nodes.find((n) => n.role === "tablist");
        expect(tablist?.gridTemplateColumns).toBe("repeat(2, minmax(0, 1fr))");
    });

    it("signs and verifies universal-ui/v1 SignedCatalogManifest with Ed25519 and renders rich Taffy UI", async () => {
        const signer = await createWebCryptoSigner("uui-k1");
        const verify = createWebCryptoVerifier();
        const manifest = await signUniversalUiCatalogManifest(signer, { aud: "com.elur.fieldpulse" });
        const ver = await verifyCatalogManifest(manifest, verify, [signer.publicKey()], "com.elur.fieldpulse");
        expect(ver.ok).toBe(true);
        expect(manifest.catalogId).toBe(UNIVERSAL_UI_CATALOG_ID);

        const registry = createCatalogRegistry();
        registerUniversalUiCatalog(registry, { mode: "light", platform: "android" });
        expect(registry.supportedCatalogIds()).toContain(UNIVERSAL_UI_CATALOG_ID);

        const renderer = createA2uiRenderer({
            catalogRegistry: registry,
            designAdapter: createUniversalUiDesignAdapter({ mode: "light", platform: "android" }),
        });
        renderer.apply({
            version: "1.0",
            createSurface: { surfaceId: "ops", catalogId: UNIVERSAL_UI_CATALOG_ID },
        });
        renderer.apply({
            version: "1.0",
            updateComponents: {
                surfaceId: "ops",
                components: [
                    { id: "root", component: "Column", children: ["bar", "kpis", "row1", "btn"] },
                    { id: "bar", component: "ElurAppBar", title: "FieldPulse Ops", subtitle: "Taffy Grid + MCP", leadingIcon: "shield-check" },
                    { id: "kpis", component: "ElurStatGrid", children: ["k1", "k2"] },
                    { id: "k1", component: "ElurStatCard", label: "Abiertas", value: "3", icon: "activity" },
                    { id: "k2", component: "ElurStatCard", label: "Presupuesto", value: "$4,480", unit: "USD", delta: "+8%", deltaTone: "success" },
                    { id: "row1", component: "ElurListItem", title: "FP-101 · Transformador T4", subtitle: "Subestación Norte", leadingIcon: "zap", badgeLabel: "CRÍTICA", badgeTone: "danger", chevron: true },
                    { id: "btn", component: "ElurButton", label: "Sincronizar", variant: "tonal", leadingIcon: "refresh" },
                ],
            },
        });
        const env = renderer.envelope("ops");
        expect(env).not.toBeNull();

        const oracle = await loadTaffyOracle();
        const mounted = mountEnvelope(env!, {}, { mode: "static" });
        const input = irToOracleInput(mounted.document.root, mounted.signals, { w: 390, h: 844 }, { includeContentSize: true });
        const rects = oracle.evalRects(input.lines.join("\n"));
        const errs = layoutRules(input.nodes, rects, { w: 390, h: 844 }).filter((d) => d.severity === "error");
        expect(errs).toHaveLength(0);
    });

    it("renders all 18 @elurjs/universal-ui component builders cleanly through Taffy WASM", async () => {
        const ds = resolveDesignSystem({ mode: "dark", platform: "ios" });
        const env: SduiEnvelope = {
            sdui: 2,
            signals: { tab: 0, nav: 0, vw: 390, openModal: false },
            doc: {
                root: buildPageContainer(ds, {
                    id: "page",
                    children: [
                        buildAppBar(ds, { title: "Demo", subtitle: "Universal UI", leadingIcon: "home" }),
                        buildStatGrid(ds, {
                            children: [
                                buildStatCard(ds, { label: "Activas", value: "12", unit: "ops", icon: "activity" }),
                                buildStatCard(ds, { label: "Resueltas", value: "98%", delta: "+4%", deltaTone: "success" }),
                            ],
                        }),
                        buildTabs(ds, {
                            id: "mainTabs",
                            activeSignal: "tab",
                            tabs: [
                                { id: "a", label: "Lista", icon: "list", content: buildListItem(ds, { title: "Orden 1", subtitle: "Norte", leadingIcon: "wrench", badgeLabel: "OK", badgeTone: "success", chevron: true }) },
                                { id: "b", label: "Ajustes", icon: "settings", content: buildSwitch(ds, { label: "Alertas", checked: true }) },
                            ],
                        }),
                        buildCard(ds, {
                            children: [
                                buildAvatar(ds, { initials: "DR", status: "online" }),
                                buildBadge(ds, { label: "En línea", tone: "success", dot: true }),
                                buildProgressBar(ds, { value: 72, label: "Progreso" }),
                                buildSpinner(ds, {}),
                                buildSkeleton(ds, { variant: "text", lines: 2 }),
                                buildFormGrid(ds, { children: [buildTextField(ds, { label: "Zona", placeholder: "Norte" })] }),
                                buildButton(ds, { label: "Guardar", variant: "primary", leadingIcon: "save" }),
                                buildEmptyState(ds, { title: "Sin alertas", description: "Todo operando normal" }),
                                buildVectorIcon(ds, { name: "sparkles", size: "md" }),
                                buildText(ds, { text: "v0.6.0", variant: "caption", tone: "muted" }),
                            ],
                        }),
                        buildNavigationShell(ds, {
                            id: "shell",
                            activeSignal: "nav",
                            items: [{ id: "h", label: "Inicio", icon: "home" }, { id: "s", label: "Ajustes", icon: "settings" }],
                            content: buildText(ds, { text: "Contenido" }),
                        }),
                        buildSheetModal(ds, { id: "sheet", openSignal: "openModal", title: "Detalle", content: buildText(ds, { text: "Info" }) }),
                        buildToast(ds, { message: "Sincronizado", tone: "success" }),
                    ],
                }),
            },
        };
        const oracle = await loadTaffyOracle();
        const mounted = mountEnvelope(env, {}, { mode: "static" });
        const input = irToOracleInput(mounted.document.root, mounted.signals, { w: 390, h: 844 }, { includeContentSize: true });
        const rects = oracle.evalRects(input.lines.join("\n"));
        expect(Object.keys(rects).length).toBeGreaterThan(20);
        expect(createUniversalUiCatalogManifest().catalogId).toBe(UNIVERSAL_UI_CATALOG_ID);
    });
});

describe("Taffy 0.14 WASM Oracle — new validation superpowers & MCP gateway integration", () => {
    it("calibrates text widths by glyph category and bold weight", () => {
        const narrow = estimateTextWidth("iiiiii", 16, 400);
        const wide = estimateTextWidth("WWWWWW", 16, 400);
        const bold = estimateTextWidth("Hello", 16, 700);
        const reg = estimateTextWidth("Hello", 16, 400);
        expect(wide).toBeGreaterThan(narrow * 2);
        expect(bold).toBeGreaterThan(reg);
    });

    it("detects clipped-by-parent via Taffy +content, grid-track-overflow, safe-area-intrusion, touch-spacing, and design rules", async () => {
        const oracle = await loadTaffyOracle();

        // 1. clipped-by-parent via +content
        const clipEnv: SduiEnvelope = {
            sdui: 2,
            doc: {
                root: {
                    id: "root",
                    type: "column",
                    style: { width: 390, height: 844 },
                    children: [
                        {
                            id: "clipBox",
                            type: "row",
                            style: { width: 100, height: 40, overflow: "hidden" },
                            children: [{ id: "wideChild", type: "column", style: { width: 220, height: 20 } }],
                        },
                    ],
                },
            },
        };
        const cm = mountEnvelope(clipEnv, {}, { mode: "static" });
        const ci = irToOracleInput(cm.document.root, cm.signals, { w: 390, h: 844 }, { includeContentSize: true });
        const cr = oracle.evalRects(ci.lines.join("\n"));
        expect(cr.clipBox?.cw).toBeGreaterThanOrEqual(220);
        const clipDiags = layoutRules(ci.nodes, cr, { w: 390, h: 844 });
        expect(clipDiags.some((d) => d.rule === "sdui.layout.clipped-by-parent")).toBe(true);

        // 2. grid-track-overflow + touch-spacing + flat-bullet-wall + primary-competition + safe-area
        const badEnv: SduiEnvelope = {
            sdui: 2,
            doc: {
                root: {
                    id: "root",
                    type: "column",
                    style: { width: 390, height: 844 },
                    children: [
                        {
                            id: "badGrid",
                            type: "column",
                            style: { display: "grid", gridTemplateColumns: "220px 220px", gap: 12 },
                            children: [
                                { id: "g1", type: "column", style: { height: 20 } },
                                { id: "g2", type: "column", style: { height: 20 } },
                            ],
                        },
                        {
                            id: "tightBtns",
                            type: "row",
                            style: { gap: 2 },
                            children: [
                                { id: "b1", type: "button", text: "A", style: { minWidth: 44, minHeight: 44, backgroundColor: "#2563EB" } },
                                { id: "b2", type: "button", text: "B", style: { minWidth: 44, minHeight: 44, backgroundColor: "#2563EB" } },
                                { id: "b3", type: "button", text: "C", style: { minWidth: 44, minHeight: 44, backgroundColor: "#2563EB" } },
                            ],
                        },
                        {
                            id: "bullets",
                            type: "text",
                            text: "• Uno\n• Dos\n• Tres\n• Cuatro",
                            style: { fontSize: 15 },
                        },
                    ],
                },
            },
        };
        const bm = mountEnvelope(badEnv, {}, { mode: "static" });
        const bi = irToOracleInput(bm.document.root, bm.signals, { w: 390, h: 844 }, { includeContentSize: true });
        const br = oracle.evalRects(bi.lines.join("\n"));
        const bLayout = layoutRules(bi.nodes, br, { w: 390, h: 844 });
        const bA11y = a11yRules(bi.nodes, br, { viewportWidth: 390 });
        const bSafe = safeAreaRules(bi.nodes, br, { w: 390, h: 844 });
        const bDesign = designRules(bi.nodes, br, { w: 390, h: 844 });

        expect(bLayout.some((d) => d.rule === "sdui.layout.grid-track-overflow")).toBe(true);
        expect(bA11y.some((d) => d.rule === "sdui.a11y.touch-spacing")).toBe(true);
        expect(bSafe.some((d) => d.rule === "sdui.layout.safe-area-intrusion")).toBe(true);
        expect(bDesign.some((d) => d.rule === "sdui.design.primary-competition")).toBe(true);
        expect(bDesign.some((d) => d.rule === "sdui.design.flat-bullet-wall")).toBe(true);
        expect(computeDesignScore([...bLayout, ...bA11y, ...bDesign])).toBeLessThan(100);
    });

    it("avoids false-positive overlap on position:absolute Avatar+StatusDot and runs extended WASM checks cleanly", async () => {
        const oracle = await loadTaffyOracle();
        const ds = resolveDesignSystem({ mode: "light", platform: "ios" });
        const env: SduiEnvelope = {
            sdui: 2,
            doc: {
                root: {
                    id: "root",
                    type: "column",
                    style: { paddingTop: 64, paddingBottom: 40, paddingInline: 16, gap: 12 },
                    children: [
                        buildAvatar(ds, { id: "av", initials: "EL", status: "online" }),
                        buildText(ds, { id: "t1", text: "Sistema operativo listo", variant: "title" }),
                    ],
                },
            },
        };
        const mounted = mountEnvelope(env, {}, { mode: "static" });
        const input = irToOracleInput(mounted.document.root, mounted.signals, { w: 390, h: 844 }, { includeContentSize: true });
        const rects = oracle.evalRects(input.lines.join("\n"));
        const lDiags = layoutRules(input.nodes, rects, { w: 390, h: 844 });
        expect(lDiags.some((d) => d.rule === "sdui.layout.overlap")).toBe(false);

        const ext = runExtendedOracleChecks(
            mounted.document.root,
            mounted.signals,
            (p) => oracle.evalRects(p),
            { w: 390, h: 844 },
        );
        expect(ext.safeArea.ok).toBe(true);
        expect(ext.rtlParity.ok).toBe(true);
        expect(ext.design.score).toBeGreaterThanOrEqual(90);
    });

    it("exposes checks, design.score, and customCatalogs through MCP gateway", async () => {
        const oracle = await loadTaffyOracle();
        const registry = createCatalogRegistry();
        registerUniversalUiCatalog(registry, { mode: "light" });
        const gw = createSduiGateway({
            appId: "com.elur.test",
            oracle,
            catalogRegistry: registry,
            designAdapter: createUniversalUiDesignAdapter({ mode: "light" }),
        });

        const catRes = await gw.fetch(new Request("http://127.0.0.1/mcp", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "sdui_catalog", arguments: {} } }),
        }));
        const catJson = JSON.parse((await catRes.json()).result.content[0].text);
        expect(catJson.customCatalogs).toContain(UNIVERSAL_UI_CATALOG_ID);
        expect(catJson.designAdapterEnabled).toBe(true);
        expect(catJson.designEngine?.name).toBe(DESIGN_ENGINE_NAME);
        expect(catJson.designEngine?.responsiveComponents).toContain("ElurSplit");
        expect(Array.isArray(catJson.customCatalogManifests)).toBe(true);
        const manifestComps = Object.keys(catJson.customCatalogManifests[0].components);
        expect(manifestComps.length).toBeGreaterThanOrEqual(22);
        expect(manifestComps).toContain("ElurPage");
        expect(manifestComps).toContain("ElurGrid");
        expect(manifestComps).toContain("ElurSplit");
        expect(manifestComps).toContain("ElurNavigationShell");
        expect(manifestComps).toContain("ElurSheetModal");

        // Verify sdui_schema exposes all Elur Forma components & responsive props across all 5 formats
        for (const fmt of ["json-schema", "openai", "anthropic", "gemini", "gbnf"] as const) {
            const schRes = await gw.fetch(new Request("http://127.0.0.1/mcp", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    jsonrpc: "2.0",
                    id: 10,
                    method: "tools/call",
                    params: { name: "sdui_schema", arguments: { format: fmt } },
                }),
            }));
            const raw = (await schRes.json()).result.content[0].text;
            expect(raw).toContain("ElurPage");
            expect(raw).toContain("ElurSplit");
            expect(raw).toContain("ElurStatGrid");
            expect(raw).toContain("maxWidth");
            expect(raw).toContain("minItemWidth");
        }

        // Verify ElurSplit intrinsic Taffy Grid geometry: 1-col stacked on mobile (390), 2-col side-by-side on desktop (1280)
        const ds = resolveDesignSystem({ mode: "light", platform: "web" });
        const splitEnv: SduiEnvelope = {
            sdui: 2,
            doc: {
                root: buildPage(ds, {
                    id: "page",
                    children: [
                        buildSplit(ds, {
                            id: "split",
                            primary: { id: "paneA", type: "column", style: { height: 120 } },
                            secondary: { id: "paneB", type: "column", style: { height: 120 } },
                        }),
                        buildGrid(ds, {
                            id: "grid3",
                            minItemWidth: 200,
                            children: [
                                { id: "c1", type: "column", style: { height: 60 } },
                                { id: "c2", type: "column", style: { height: 60 } },
                            ],
                        }),
                    ],
                }),
            },
        };
        const sm = mountEnvelope(splitEnv, {}, { mode: "static" });
        const mobIn = irToOracleInput(sm.document.root, sm.signals, { w: 390, h: 844 }, { includeContentSize: true });
        const mobRects = oracle.evalRects(mobIn.lines.join("\n"));
        // On 390px mobile: paneB is stacked BELOW paneA (same x, larger y), 0 overflow
        expect(mobRects.paneB.y).toBeGreaterThanOrEqual(mobRects.paneA.y + mobRects.paneA.h);
        expect(mobRects.paneA.x + mobRects.paneA.w).toBeLessThanOrEqual(390.5);

        const deskIn = irToOracleInput(sm.document.root, sm.signals, { w: 1280, h: 800 }, { includeContentSize: true });
        const deskRects = oracle.evalRects(deskIn.lines.join("\n"));
        // On 1280px desktop: page constrained to maxWidth=1040, paneA & paneB side-by-side (same y, paneB.x > paneA.x)
        expect(deskRects.page.w).toBeLessThanOrEqual(1040.5);
        expect(Math.abs(deskRects.paneA.y - deskRects.paneB.y)).toBeLessThan(1);
        expect(deskRects.paneB.x).toBeGreaterThan(deskRects.paneA.x + deskRects.paneA.w - 1);

        // Verify custom catalog ElurButton lowers action.requiresPermission + action.module (`call`) to events.press
        const hwRenderer = createA2uiRenderer({
            catalogRegistry: registry,
            designAdapter: createUniversalUiDesignAdapter({ mode: "light" }),
        });
        hwRenderer.apply({ version: "1.0", createSurface: { surfaceId: "hw", catalogId: UNIVERSAL_UI_CATALOG_ID } });
        hwRenderer.apply({
            version: "1.0",
            updateComponents: {
                surfaceId: "hw",
                components: [
                    { id: "root", component: "Column", children: ["btnCam"] },
                    {
                        id: "btnCam",
                        component: "ElurButton",
                        label: "Foto",
                        leadingIcon: "camera",
                        action: {
                            requiresPermission: { permission: "camera", statusPath: "/perms/camera" },
                            module: {
                                call: "camera.capturePhoto",
                                args: { quality: 0.7 },
                                statusPath: "/capture/cameraStatus",
                                resultPath: "/capture/photo",
                            },
                        },
                    },
                ],
            },
        });
        const hwEnv = hwRenderer.envelope("hw");
        expect(hwEnv).not.toBeNull();
        const hwStr = JSON.stringify(hwEnv);
        expect(hwStr).toContain("a2ui.module");
        expect(hwStr).toContain("camera.capturePhoto");
        expect(hwStr).toContain("\"name\":\"camera\"");

        const inspRes = await gw.fetch(new Request("http://127.0.0.1/mcp", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 2,
                method: "tools/call",
                params: {
                    name: "a2ui_inspect",
                    arguments: {
                        surfaceId: "home",
                        messages: [
                            { version: "1.0", createSurface: { surfaceId: "home", catalogId: UNIVERSAL_UI_CATALOG_ID } },
                            {
                                version: "1.0",
                                updateComponents: {
                                    surfaceId: "home",
                                    components: [
                                        { id: "root", component: "Column", children: ["hdr", "grid"] },
                                        { id: "hdr", component: "ElurAppBar", title: "Ops", leadingIcon: "home" },
                                        { id: "grid", component: "ElurStatGrid", children: ["s1", "s2"] },
                                        { id: "s1", component: "ElurStatCard", label: "OK", value: "10" },
                                        { id: "s2", component: "ElurStatCard", label: "Alertas", value: "2" },
                                    ],
                                },
                            },
                        ],
                    },
                },
            }),
        }));
        const inspJson = JSON.parse((await inspRes.json()).result.content[0].text);
        expect(inspJson.ok).toBe(true);
        expect(inspJson.checks).toBeDefined();
        expect(typeof inspJson.checks.design.score).toBe("number");
        expect(inspJson.checks.rtlParity.ok).toBe(true);
    });
});
