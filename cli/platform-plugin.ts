// cli/platform-plugin.ts — re-export tipado de cli/platform-plugin.mjs (ADR-0101).
export {
    type BundlerPlugin,
    PLATFORM_FILE_ORDER,
    resolvePlatformFile,
    platformResolvePlugin,
    platformDefines,
} from "./platform-plugin.mjs";
