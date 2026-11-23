export interface BundlerPlugin {
    name: string;
    setup(build: any): void;
}
export const PLATFORM_FILE_ORDER: Record<string, string[]>;
export function resolvePlatformFile(spec: string, importerDir: string, platform: string): string | null;
export function platformResolvePlugin(platform: string): BundlerPlugin;
export function platformDefines(platform: string): Record<string, string>;
