// packages/universal-ui/src/tokens/typography.ts
// Multiplatform typographic scale with calibrated lineHeight, letterSpacing and tabularNums.

export type TypographyRole =
    | "display"
    | "h1"
    | "h2"
    | "h3"
    | "title"
    | "body"
    | "bodySm"
    | "label"
    | "caption"
    | "mono";

export interface TypographySpec {
    readonly fontSize: number;
    readonly lineHeight: number;
    readonly fontWeight: number;
    readonly letterSpacing: number;
    readonly tabularNums?: boolean;
    readonly mono?: boolean;
}

/** ADR-0140: `lineHeight` is a unitless CSS multiplier (`N × fontSize`) across Web, Android, iOS, Linux, Windows. */
export const TYPOGRAPHY_SCALE: Readonly<Record<TypographyRole, TypographySpec>> = {
    display: { fontSize: 30, lineHeight: 1.2,  fontWeight: 700, letterSpacing: -0.6, tabularNums: true },
    h1:      { fontSize: 24, lineHeight: 1.25, fontWeight: 700, letterSpacing: -0.4 },
    h2:      { fontSize: 19, lineHeight: 1.3,  fontWeight: 600, letterSpacing: -0.2 },
    h3:      { fontSize: 17, lineHeight: 1.35, fontWeight: 600, letterSpacing: -0.15 },
    title:   { fontSize: 16, lineHeight: 1.35, fontWeight: 600, letterSpacing: -0.1 },
    body:    { fontSize: 15, lineHeight: 1.45, fontWeight: 400, letterSpacing: 0 },
    bodySm:  { fontSize: 13, lineHeight: 1.4,  fontWeight: 400, letterSpacing: 0 },
    label:   { fontSize: 13, lineHeight: 1.35, fontWeight: 600, letterSpacing: 0.1 },
    caption: { fontSize: 12, lineHeight: 1.35, fontWeight: 500, letterSpacing: 0.2, tabularNums: true },
    mono:    { fontSize: 13, lineHeight: 1.4,  fontWeight: 500, letterSpacing: 0, tabularNums: true, mono: true },
};

export interface FontStacks {
    readonly sans: string;
    readonly mono: string;
}

export const PLATFORM_FONT_STACKS: Readonly<Record<string, FontStacks>> = {
    ios: {
        sans: "-apple-system, SF Pro Text, sans-serif",
        mono: "SF Mono, ui-monospace, monospace",
    },
    android: {
        sans: "Roboto, sans-serif",
        mono: "Roboto Mono, monospace",
    },
    web: {
        sans: "Inter, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, system-ui, sans-serif",
        mono: "JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    },
    linux: {
        sans: "Adwaita Sans, Cantarell, Inter, sans-serif",
        mono: "JetBrains Mono, DejaVu Sans Mono, monospace",
    },
    windows: {
        sans: "Segoe UI Variable, Segoe UI, sans-serif",
        mono: "Cascadia Mono, Consolas, monospace",
    },
    default: {
        sans: "Inter, system-ui, sans-serif",
        mono: "ui-monospace, monospace",
    },
};
