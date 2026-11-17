// Regla de AGENTS.md: cada example es una app consumidora y lleva su
// `elur.app.json` (identidad T-2: name/applicationId/scheme/version*).
// El gate evita que un ejemplo nuevo quede a medias y detecta ids/schemes
// duplicados que romperían builds Android en el mismo workspace.

import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "../..");
const EXAMPLES = join(ROOT, "examples");

type AppJson = {
    name?: unknown;
    applicationId?: unknown;
    bundleId?: unknown;
    scheme?: unknown;
    versionName?: unknown;
    versionCode?: unknown;
};

function appDirs(): string[] {
    return readdirSync(EXAMPLES)
        .map((n) => join(EXAMPLES, n))
        .filter((p) => statSync(p).isDirectory())
        .filter((p) => existsSync(join(p, "entry.ts")) ||
            existsSync(join(p, "app.ts")))
        .sort();
}

describe("examples — identidad de app (AGENTS.md)", () => {
    it("cada example con entry/app tiene elur.app.json válido", () => {
        const missing: string[] = [];
        const invalid: string[] = [];
        for (const dir of appDirs()) {
            const cfg = join(dir, "elur.app.json");
            if (!existsSync(cfg)) {
                missing.push(dir);
                continue;
            }
            let json: AppJson;
            try {
                json = JSON.parse(readFileSync(cfg, "utf8")) as AppJson;
            } catch {
                invalid.push(`${dir}: JSON inválido`);
                continue;
            }
            for (const k of ["name", "applicationId", "scheme"] as const) {
                if (typeof json[k] !== "string" || !json[k]) {
                    invalid.push(`${dir}: falta ${k}`);
                }
            }
            if (typeof json.versionCode !== "number") {
                invalid.push(`${dir}: versionCode no numérico`);
            }
        }
        expect(missing, "examples sin elur.app.json").toEqual([]);
        expect(invalid, "elur.app.json inválidos").toEqual([]);
    });

    it("applicationId y scheme son únicos en el workspace", () => {
        const ids = new Map<string, string>();
        const schemes = new Map<string, string>();
        const dup: string[] = [];
        for (const dir of appDirs()) {
            const cfg = join(dir, "elur.app.json");
            if (!existsSync(cfg)) continue;
            const json = JSON.parse(readFileSync(cfg, "utf8")) as AppJson;
            if (typeof json.applicationId === "string") {
                if (ids.has(json.applicationId)) {
                    dup.push(`applicationId ${json.applicationId}: ` +
                        `${ids.get(json.applicationId)} y ${dir}`);
                } else {
                    ids.set(json.applicationId, dir);
                }
            }
            if (typeof json.scheme === "string") {
                if (schemes.has(json.scheme)) {
                    dup.push(`scheme ${json.scheme}: ` +
                        `${schemes.get(json.scheme)} y ${dir}`);
                } else {
                    schemes.set(json.scheme, dir);
                }
            }
        }
        expect(dup).toEqual([]);
    });
});
