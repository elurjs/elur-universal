// packages/universal-ui/src/tokens/palette.ts
// Semantic color tokens calibrated for WCAG 2.1 AA in both light and dark modes.
// Pure & DOM-free (QuickJS/Hermes/Node/Bun/Web safe).

export type ColorMode = "light" | "dark";

export type ToneName = "neutral" | "info" | "success" | "warning" | "danger";

export interface ToneTokens {
    readonly solid: string;
    readonly soft: string;
    readonly border: string;
    readonly text: string;
}

export interface AccentTokens {
    readonly solid: string;
    readonly hover: string;
    readonly soft: string;
    readonly border: string;
    readonly text: string;
    readonly onAccent: string;
}

export interface ColorPalette {
    readonly mode: ColorMode;
    readonly bg: {
        readonly canvas: string;
        readonly surface: string;
        readonly surfaceElevated: string;
        readonly surfaceSubtle: string;
        readonly surfaceMuted: string;
        readonly scrim: string;
    };
    readonly border: {
        readonly subtle: string;
        readonly strong: string;
        readonly focus: string;
    };
    readonly text: {
        readonly primary: string;
        readonly secondary: string;
        readonly muted: string;
        readonly disabled: string;
        readonly onAccent: string;
    };
    readonly accent: AccentTokens;
    readonly tone: Record<Exclude<ToneName, "neutral">, ToneTokens> & {
        readonly neutral: ToneTokens;
    };
}

interface Rgba {
    r: number;
    g: number;
    b: number;
    a: number;
}

function clampByte(n: number): number {
    return Math.max(0, Math.min(255, Math.round(n)));
}

export function parseColor(raw: string): Rgba | null {
    const s = raw.trim().toLowerCase();
    if (s === "white") return { r: 255, g: 255, b: 255, a: 1 };
    if (s === "black") return { r: 0, g: 0, b: 0, a: 1 };
    if (s === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
    if (s.startsWith("#")) {
        const hex = s.slice(1);
        if (hex.length === 3 && /^[0-9a-f]{3}$/.test(hex)) {
            return {
                r: parseInt(hex[0] + hex[0], 16),
                g: parseInt(hex[1] + hex[1], 16),
                b: parseInt(hex[2] + hex[2], 16),
                a: 1,
            };
        }
        if (hex.length === 6 && /^[0-9a-f]{6}$/.test(hex)) {
            return {
                r: parseInt(hex.slice(0, 2), 16),
                g: parseInt(hex.slice(2, 4), 16),
                b: parseInt(hex.slice(4, 6), 16),
                a: 1,
            };
        }
        if (hex.length === 8 && /^[0-9a-f]{8}$/.test(hex)) {
            return {
                r: parseInt(hex.slice(0, 2), 16),
                g: parseInt(hex.slice(2, 4), 16),
                b: parseInt(hex.slice(4, 6), 16),
                a: parseInt(hex.slice(6, 8), 16) / 255,
            };
        }
        return null;
    }
    const m = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/.exec(s);
    if (!m) return null;
    return {
        r: clampByte(Number(m[1])),
        g: clampByte(Number(m[2])),
        b: clampByte(Number(m[3])),
        a: m[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(m[4]))),
    };
}

function toHex(c: Rgba): string {
    const h = (n: number) => clampByte(n).toString(16).padStart(2, "0");
    return `#${h(c.r)}${h(c.g)}${h(c.b)}`.toUpperCase();
}

function blendOver(fg: Rgba, bg: Rgba): Rgba {
    const a = fg.a + bg.a * (1 - fg.a);
    if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
        r: clampByte((fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a),
        g: clampByte((fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a),
        b: clampByte((fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a),
        a,
    };
}

function relLuminance(c: Rgba): number {
    const lin = (v: number): number => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** WCAG 2.1 contrast ratio (`1..21`), alpha-compositing `fg` over opaque `bg`. */
export function wcagContrastRatio(fgRaw: string, bgRaw: string): number | null {
    const fg = parseColor(fgRaw);
    const bg = parseColor(bgRaw);
    if (!fg || !bg || bg.a < 0.99) return null;
    const comp = fg.a < 0.999 ? blendOver(fg, bg) : fg;
    const l1 = relLuminance(comp);
    const l2 = relLuminance(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function mixRgb(a: Rgba, b: Rgba, t: number): Rgba {
    return {
        r: clampByte(a.r + (b.r - a.r) * t),
        g: clampByte(a.g + (b.g - a.g) * t),
        b: clampByte(a.b + (b.b - a.b) * t),
        a: 1,
    };
}

/** Derives brand accent tokens guaranteeing WCAG AA legibility in light/dark. */
export function deriveAccentTokens(
    accentHex: string,
    mode: ColorMode,
    surfaceBg: string = mode === "dark" ? "#111827" : "#FFFFFF",
): AccentTokens {
    const fallback = mode === "dark" ? DARK_PALETTE.accent : LIGHT_PALETTE.accent;
    const base = parseColor(accentHex);
    const surf = parseColor(surfaceBg);
    if (!base || !surf) return fallback;

    const white: Rgba = { r: 255, g: 255, b: 255, a: 1 };
    const ink: Rgba = { r: 15, g: 23, b: 42, a: 1 };

    let solid = { ...base, a: 1 };
    // Ensure interactive solid color has at least 3.0:1 against surface background.
    for (let step = 1; step <= 6; step++) {
        const cr = wcagContrastRatio(toHex(solid), surfaceBg) ?? 0;
        if (cr >= 3.0) break;
        solid = mixRgb(solid, mode === "dark" ? white : ink, 0.14);
    }

    const solidHex = toHex(solid);
    const crWhite = wcagContrastRatio("#FFFFFF", solidHex) ?? 0;
    const crInk = wcagContrastRatio("#0F172A", solidHex) ?? 0;
    const onAccent = crWhite >= crInk ? "#FFFFFF" : "#0F172A";

    const hover = toHex(
        mode === "dark" ? mixRgb(solid, white, 0.12) : mixRgb(solid, ink, 0.14),
    );
    const softAlpha = mode === "dark" ? 0.18 : 0.10;
    const borderAlpha = mode === "dark" ? 0.36 : 0.28;
    const soft = `rgba(${solid.r},${solid.g},${solid.b},${softAlpha})`;
    const border = `rgba(${solid.r},${solid.g},${solid.b},${borderAlpha})`;

    // Compute accessible accent text over surface + soft tint (>= 4.5:1).
    const softComposed = toHex(blendOver({ ...solid, a: softAlpha }, surf));
    let textRgb = { ...solid };
    for (let step = 0; step < 10; step++) {
        const crSoft = wcagContrastRatio(toHex(textRgb), softComposed) ?? 0;
        const crSurf = wcagContrastRatio(toHex(textRgb), surfaceBg) ?? 0;
        if (crSoft >= 4.5 && crSurf >= 4.5) break;
        textRgb = mixRgb(textRgb, mode === "dark" ? white : ink, 0.16);
    }

    return {
        solid: solidHex,
        hover,
        soft,
        border,
        text: toHex(textRgb),
        onAccent,
    };
}

export const LIGHT_PALETTE: ColorPalette = {
    mode: "light",
    bg: {
        canvas: "#F8FAFC",
        surface: "#FFFFFF",
        surfaceElevated: "#FFFFFF",
        surfaceSubtle: "#F1F5F9",
        surfaceMuted: "#E2E8F0",
        scrim: "rgba(15,23,42,0.45)",
    },
    border: {
        subtle: "#E2E8F0",
        strong: "#CBD5E1",
        focus: "#2563EB",
    },
    text: {
        primary: "#0F172A",
        secondary: "#475569",
        muted: "#64748B",
        disabled: "#94A3B8",
        onAccent: "#FFFFFF",
    },
    accent: {
        solid: "#2563EB",
        hover: "#1D4ED8",
        soft: "rgba(37,99,235,0.10)",
        border: "rgba(37,99,235,0.28)",
        text: "#1D4ED8",
        onAccent: "#FFFFFF",
    },
    tone: {
        neutral: {
            solid: "#475569",
            soft: "#F1F5F9",
            border: "#CBD5E1",
            text: "#334155",
        },
        success: {
            solid: "#15803D",
            soft: "rgba(22,163,74,0.12)",
            border: "rgba(22,163,74,0.30)",
            text: "#166534",
        },
        warning: {
            solid: "#B45309",
            soft: "rgba(217,119,6,0.12)",
            border: "rgba(217,119,6,0.32)",
            text: "#92400E",
        },
        danger: {
            solid: "#DC2626",
            soft: "rgba(220,38,38,0.12)",
            border: "rgba(220,38,38,0.30)",
            text: "#B91C1C",
        },
        info: {
            solid: "#0369A1",
            soft: "rgba(2,132,199,0.12)",
            border: "rgba(2,132,199,0.30)",
            text: "#075985",
        },
    },
};

export const DARK_PALETTE: ColorPalette = {
    mode: "dark",
    bg: {
        canvas: "#090D16",
        surface: "#111827",
        surfaceElevated: "#182235",
        surfaceSubtle: "#1E293B",
        surfaceMuted: "#273449",
        scrim: "rgba(0,0,0,0.68)",
    },
    border: {
        subtle: "rgba(148,163,184,0.18)",
        strong: "rgba(148,163,184,0.34)",
        focus: "#60A5FA",
    },
    text: {
        primary: "#F8FAFC",
        secondary: "#94A3B8",
        muted: "#94A3B8",
        disabled: "#64748B",
        onAccent: "#FFFFFF",
    },
    accent: {
        solid: "#2563EB",
        hover: "#3B82F6",
        soft: "rgba(59,130,246,0.18)",
        border: "rgba(96,165,250,0.38)",
        text: "#93C5FD",
        onAccent: "#FFFFFF",
    },
    tone: {
        neutral: {
            solid: "#64748B",
            soft: "#1E293B",
            border: "rgba(148,163,184,0.28)",
            text: "#CBD5E1",
        },
        success: {
            solid: "#16A34A",
            soft: "rgba(34,197,94,0.18)",
            border: "rgba(74,222,128,0.35)",
            text: "#86EFAC",
        },
        warning: {
            solid: "#D97706",
            soft: "rgba(245,158,11,0.18)",
            border: "rgba(251,191,36,0.35)",
            text: "#FCD34D",
        },
        danger: {
            solid: "#DC2626",
            soft: "rgba(239,68,68,0.18)",
            border: "rgba(248,113,113,0.35)",
            text: "#FCA5A5",
        },
        info: {
            solid: "#0284C7",
            soft: "rgba(56,189,248,0.18)",
            border: "rgba(56,189,248,0.35)",
            text: "#7DD3FC",
        },
    },
};

export function createPalette(
    mode: ColorMode,
    accentColor?: string,
): ColorPalette {
    const base = mode === "dark" ? DARK_PALETTE : LIGHT_PALETTE;
    if (!accentColor) return base;
    const accent = deriveAccentTokens(accentColor, mode, base.bg.surface);
    return {
        ...base,
        border: {
            ...base.border,
            focus: mode === "dark" ? accent.text : accent.solid,
        },
        text: {
            ...base.text,
            onAccent: accent.onAccent,
        },
        accent,
    };
}
