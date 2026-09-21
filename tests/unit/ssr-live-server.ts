// tests/unit/ssr-live-server.ts — vitest globalSetup para la suite SSR
// live (:3417). Levanta `examples/ssr/serve.ts` gestionado si el puerto
// no responde — los 7 tests de hidratación no pueden quedar en skip
// silencioso (R0.4). Si un dev server ya corre, se reutiliza.

import { spawn, type ChildProcess } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = "http://localhost:3417";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
let proc: ChildProcess | undefined;

async function serverUp(): Promise<boolean> {
    try {
        const r = await fetch(BASE + "/", { signal: AbortSignal.timeout(800) });
        return r.ok;
    } catch {
        return false;
    }
}

export async function setup() {
    if (await serverUp()) return;   // server dev ya activo — reusar
    proc = spawn("bun", ["examples/ssr/serve.ts"], {
        cwd: root,
        stdio: ["ignore", "inherit", "inherit"],
    });
    const deadline = Date.now() + 90_000;   // gen-ssr-client + build + serve
    while (Date.now() < deadline) {
        if (await serverUp()) return;
        if (proc.exitCode !== null) {
            throw new Error(`[ssr-live] serve.ts terminó con código ${proc.exitCode} antes de estar listo`);
        }
        await new Promise((r) => setTimeout(r, 400));
    }
    proc.kill("SIGTERM");
    throw new Error(`[ssr-live] ${BASE} no respondió en 90s — los tests live de SSR no pueden correr`);
}

export async function teardown() {
    proc?.kill("SIGTERM");
}
