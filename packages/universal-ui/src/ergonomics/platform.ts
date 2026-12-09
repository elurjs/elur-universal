// packages/universal-ui/src/ergonomics/platform.ts
// Build-time platform ergonomics via __ELUR_PLATFORM__ (ADR-0101).
// "Neutral in aesthetic, native in ergonomics" across iOS, Android, Web, Linux, Windows.

import { Platform, type PlatformName } from "@elurjs/universal/platform";
import { PLATFORM_FONT_STACKS, type FontStacks } from "../tokens/typography";

export interface PlatformErgonomics {
    readonly platform: PlatformName;
    readonly isTouchPrimary: boolean;
    readonly minTouchHeight: number;
    readonly minTouchSpacing: number;
    readonly pressOpacity: number;
    readonly pressScale: number;
    readonly showHoverCursor: boolean;
    readonly defaultTabVariant: "segmented" | "underline";
    readonly defaultButtonRadiusAdaptive: number;
    readonly fonts: FontStacks;
    readonly defaultSafeArea: { readonly top: number; readonly bottom: number };
}

export function getPlatformErgonomics(
    override?: PlatformName,
): PlatformErgonomics {
    const os: PlatformName = override ?? Platform.OS;

    if (os === "ios") {
        return {
            platform: "ios",
            isTouchPrimary: true,
            minTouchHeight: 44,
            minTouchSpacing: 8,
            pressOpacity: 0.72,
            pressScale: 0.98,
            showHoverCursor: false,
            defaultTabVariant: "segmented",
            defaultButtonRadiusAdaptive: 12,
            fonts: PLATFORM_FONT_STACKS.ios,
            defaultSafeArea: { top: 59, bottom: 34 },
        };
    }

    if (os === "android") {
        return {
            platform: "android",
            isTouchPrimary: true,
            minTouchHeight: 48,
            minTouchSpacing: 8,
            pressOpacity: 0.84,
            pressScale: 0.98,
            showHoverCursor: false,
            defaultTabVariant: "underline",
            defaultButtonRadiusAdaptive: 20,
            fonts: PLATFORM_FONT_STACKS.android,
            defaultSafeArea: { top: 28, bottom: 24 },
        };
    }

    if (os === "linux") {
        return {
            platform: "linux",
            isTouchPrimary: false,
            minTouchHeight: 38,
            minTouchSpacing: 6,
            pressOpacity: 0.88,
            pressScale: 0.99,
            showHoverCursor: true,
            defaultTabVariant: "segmented",
            defaultButtonRadiusAdaptive: 8,
            fonts: PLATFORM_FONT_STACKS.linux,
            defaultSafeArea: { top: 0, bottom: 0 },
        };
    }

    if (os === "windows") {
        return {
            platform: "windows",
            isTouchPrimary: false,
            minTouchHeight: 38,
            minTouchSpacing: 6,
            pressOpacity: 0.88,
            pressScale: 0.99,
            showHoverCursor: true,
            defaultTabVariant: "underline",
            defaultButtonRadiusAdaptive: 6,
            fonts: PLATFORM_FONT_STACKS.windows,
            defaultSafeArea: { top: 0, bottom: 0 },
        };
    }

    return {
        platform: os,
        isTouchPrimary: false,
        minTouchHeight: 40,
        minTouchSpacing: 6,
        pressOpacity: 0.88,
        pressScale: 0.99,
        showHoverCursor: true,
        defaultTabVariant: "segmented",
        defaultButtonRadiusAdaptive: 10,
        fonts: PLATFORM_FONT_STACKS.web,
        defaultSafeArea: { top: 0, bottom: 0 },
    };
}
