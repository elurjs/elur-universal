// packages/universal-ui/src/tokens/presets.ts
// Universal design token resolver supporting "elur" (default neutral) and "adaptive" presets.

import type { PlatformName } from "@elurjs/universal/platform";
import { createTheme, type Theme } from "@elurjs/universal";
import { getPlatformErgonomics, type PlatformErgonomics } from "../ergonomics/platform";
import { createPalette, type ColorMode, type ColorPalette } from "./palette";
import {
    MOTION, RADIUS, SHADOW_CSS_DARK, SHADOW_CSS_LIGHT, SPACE, Z_INDEX,
    type ElevationLevel,
} from "./scale";
import { TYPOGRAPHY_SCALE } from "./typography";

export const DESIGN_ENGINE_NAME = "Elur Forma";
export const DESIGN_ENGINE_VERSION = "0.6.0";

export type DesignPreset = "elur" | "adaptive";

export interface DesignSystemOptions {
    readonly mode?: ColorMode;
    readonly preset?: DesignPreset;
    readonly accentColor?: string;
    readonly platform?: PlatformName;
    readonly fontFamily?: string;
    readonly reducedMotion?: boolean;
}

export interface ResolvedDesignSystem {
    readonly mode: ColorMode;
    readonly preset: DesignPreset;
    readonly palette: ColorPalette;
    readonly ergonomics: PlatformErgonomics;
    readonly typography: typeof TYPOGRAPHY_SCALE;
    readonly space: typeof SPACE;
    readonly radius: typeof RADIUS;
    readonly zIndex: typeof Z_INDEX;
    readonly motion: typeof MOTION;
    readonly reducedMotion: boolean;
    readonly buttonRadius: number;
    readonly cardRadius: number;
    readonly defaultTabVariant: "segmented" | "underline";
    readonly fontFamilySans: string;
    readonly fontFamilyMono: string;
    shadowCss(level: ElevationLevel): string;
}

export function resolveDesignSystem(
    opts: DesignSystemOptions = {},
): ResolvedDesignSystem {
    const mode: ColorMode = opts.mode ?? "light";
    const preset: DesignPreset = opts.preset ?? "elur";
    const ergonomics = getPlatformErgonomics(opts.platform);
    const palette = createPalette(mode, opts.accentColor);
    const shadows = mode === "dark" ? SHADOW_CSS_DARK : SHADOW_CSS_LIGHT;

    const buttonRadius = preset === "adaptive"
        ? ergonomics.defaultButtonRadiusAdaptive
        : RADIUS.md;
    const cardRadius = preset === "adaptive" && ergonomics.platform === "windows"
        ? RADIUS.sm
        : RADIUS.lg;
    const defaultTabVariant = preset === "adaptive"
        ? ergonomics.defaultTabVariant
        : "segmented";

    return {
        mode,
        preset,
        palette,
        ergonomics,
        typography: TYPOGRAPHY_SCALE,
        space: SPACE,
        radius: RADIUS,
        zIndex: Z_INDEX,
        motion: MOTION,
        reducedMotion: Boolean(opts.reducedMotion),
        buttonRadius,
        cardRadius,
        defaultTabVariant,
        fontFamilySans: opts.fontFamily ?? ergonomics.fonts.sans,
        fontFamilyMono: ergonomics.fonts.mono,
        shadowCss(level: ElevationLevel): string {
            return shadows[level];
        },
    };
}

/** Reactive light/dark theme built on top of Elur's core `createTheme` (ADR-0132). */
export function createUniversalTheme(opts: {
    accentColor?: string;
    initial?: ColorMode | "system";
    persist?: string;
    cookie?: string;
} = {}): Theme<ColorMode> {
    const light = createPalette("light", opts.accentColor);
    const dark = createPalette("dark", opts.accentColor);
    const flatten = (p: ColorPalette): Record<string, string | number> => ({
        bgCanvas: p.bg.canvas,
        bgSurface: p.bg.surface,
        bgSurfaceElevated: p.bg.surfaceElevated,
        bgSurfaceSubtle: p.bg.surfaceSubtle,
        bgSurfaceMuted: p.bg.surfaceMuted,
        bgScrim: p.bg.scrim,
        borderSubtle: p.border.subtle,
        borderStrong: p.border.strong,
        borderFocus: p.border.focus,
        textPrimary: p.text.primary,
        textSecondary: p.text.secondary,
        textMuted: p.text.muted,
        textDisabled: p.text.disabled,
        textOnAccent: p.text.onAccent,
        accentSolid: p.accent.solid,
        accentHover: p.accent.hover,
        accentSoft: p.accent.soft,
        accentBorder: p.accent.border,
        accentText: p.accent.text,
        successSolid: p.tone.success.solid,
        successSoft: p.tone.success.soft,
        successText: p.tone.success.text,
        warningSolid: p.tone.warning.solid,
        warningSoft: p.tone.warning.soft,
        warningText: p.tone.warning.text,
        dangerSolid: p.tone.danger.solid,
        dangerSoft: p.tone.danger.soft,
        dangerText: p.tone.danger.text,
        infoSolid: p.tone.info.solid,
        infoSoft: p.tone.info.soft,
        infoText: p.tone.info.text,
    });
    return createTheme({
        modes: {
            light: flatten(light),
            dark: flatten(dark),
        },
        initial: opts.initial ?? "system",
        system: { light: "light", dark: "dark" },
        ...(opts.persist ? { persist: opts.persist } : {}),
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
    });
}
