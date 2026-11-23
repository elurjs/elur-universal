export const ADDABLE_TARGETS: readonly ("android" | "linux" | "windows")[];
export const TARGET_SCRIPTS: Record<string, Record<string, string>>;
export function resolveElurPkgDir(name: string, project: string, root: string): string | null;
export function importToolchainModule(specifier: string, project: string, root: string): Promise<any>;
export function resolveHermescBin(project: string, root: string): string | null;
export function isPlatformInstalled(target: string, project: string, root: string): boolean;
export function findLinuxHostBin(project: string, root: string): string | null;
export function findLinuxHostSource(project: string, root: string): string | null;
export function findWindowsHostBin(project: string, root: string): string | null;
export function findWindowsHostVcxproj(project: string, root: string): string | null;
export function findAndroidTemplateDir(project: string, root: string): string | null;
export function scaffoldAndroidTarget(opts: {
    tplDir: string;
    destDir: string;
    appName: string;
    appId: string;
    scheme: string;
}): string;
