// packages/universal-ui/src/tokens/scale.ts
// 4pt spatial rhythm, radii, elevation/shadow, z-index and motion tokens.

export const SPACE = {
    0: 0,
    1: 4,
    2: 8,
    3: 12,
    4: 16,
    5: 20,
    6: 24,
    8: 32,
    10: 40,
} as const;

export type SpaceKey = keyof typeof SPACE;

export const RADIUS = {
    none: 0,
    xs: 6,
    sm: 8,
    md: 12,
    lg: 16,
    xl: 20,
    full: 9999,
} as const;

export type RadiusKey = keyof typeof RADIUS;

export type ElevationLevel = "none" | "sm" | "md" | "lg";

export const SHADOW_CSS_LIGHT: Readonly<Record<ElevationLevel, string>> = {
    none: "none",
    sm: "0 1px 3px rgba(15,23,42,0.08), 0 1px 2px rgba(15,23,42,0.04)",
    md: "0 4px 12px rgba(15,23,42,0.10), 0 2px 4px rgba(15,23,42,0.05)",
    lg: "0 12px 28px rgba(15,23,42,0.16), 0 4px 10px rgba(15,23,42,0.08)",
};

export const SHADOW_CSS_DARK: Readonly<Record<ElevationLevel, string>> = {
    none: "none",
    sm: "0 1px 3px rgba(0,0,0,0.35)",
    md: "0 6px 16px rgba(0,0,0,0.45)",
    lg: "0 14px 32px rgba(0,0,0,0.60)",
};

export const Z_INDEX = {
    base: 0,
    sticky: 10,
    dropdown: 20,
    overlay: 30,
    modal: 40,
    toast: 50,
} as const;

export const MOTION = {
    durationFast: 120,
    durationNormal: 220,
    durationSlow: 320,
    pressScaleMobile: 0.98,
    pressScaleDesktop: 0.99,
} as const;

export function resolveMotionDuration(
    ms: number,
    isReducedMotion?: boolean,
): number {
    return isReducedMotion ? 0 : ms;
}
