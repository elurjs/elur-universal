#!/usr/bin/env bun
// cli/create-app.mjs — scaffold de app consumidora (ADR-0103,
// ownership híbrido): materializa un proyecto Elur en <dir> —
// package.json + elur.app.json + src/{app,entry}.ts + copia del
// template targets/android con applicationId/scheme sustituidos.
//
//   bun cli/elur.mjs create <dir> [--name "Mi App"] [--id com.x.app]
//       [--scheme miapp]
//
// La copia del proyecto Android excluye outputs (.gradle/, build/,
// assets generados, local.properties — el SDK local nunca viaja). El
// proyecto copiado es del usuario: editable pero regenerable.

import {
    cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync,
} from "node:fs";
import { resolve, dirname, join, basename } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

const args = process.argv.slice(2);
const dest = args[0] && !args[0].startsWith("--") ? resolve(args[0]) : null;
const opt = (n) => {
    const i = args.indexOf(n);
    return i >= 0 ? args[i + 1] : undefined;
};

if (!dest) {
    console.error(
        "uso: elur create <dir> [--name 'Mi App'] [--id com.x.app] [--scheme miapp]");
    process.exit(1);
}
if (existsSync(dest) && readdirSync(dest).length) {
    console.error(`[create] ${dest} existe y no está vacío`);
    process.exit(1);
}

const appName = opt("--name") ?? basename(dest);
const appId = opt("--id") ??
    `com.example.${appName.toLowerCase().replace(/[^a-z0-9]+/g, "") || "app"}`;
const scheme = opt("--scheme") ??
    (appName.toLowerCase().replace(/[^a-z0-9]+/g, "") || "app");

mkdirSync(join(dest, "src"), { recursive: true });

writeFileSync(join(dest, "package.json"), JSON.stringify({
    name: appName.toLowerCase().replace(/\s+/g, "-"),
    private: true,
    type: "module",
    dependencies: { "@elurjs/universal": `file:${root}` },
}, null, 4) + "\n");

writeFileSync(join(dest, "elur.app.json"), JSON.stringify({
    name: appName,
    applicationId: appId,
    bundleId: appId,
    scheme,
    engine: "hermes",
    versionName: "1.0.0",
    versionCode: 1,
}, null, 4) + "\n");

writeFileSync(join(dest, "src/app.ts"), `// App — mismo source en todas las plataformas.
import { signal } from "@elurjs/universal";
import { ui } from "@elurjs/universal";

export function createApp() {
    const count = signal(0);
    return {
        document: ui\`
            <column id="root" style=\${{ gap: 12, padding: 16 }}>
                <text as="h1">${appName}</text>
                <text>Contador: \${count}</text>
                <button @press=\${() => { count.value += 1; }}>
                    <text>+ Incrementar</text>
                </button>
            </column>
        \`,
        signals: {},
        handlers: {},
    };
}
`);

writeFileSync(join(dest, "src/entry.ts"), `// Entry único (ADR-0101): mountApp resuelve la plataforma en
// build — este archivo sirve a web y Android tal cual.
import { mountApp } from "@elurjs/universal/app/mount";
import { createApp } from "./app";

void mountApp(createApp());
`);

// Copia del host Android (template del framework — excluye outputs).
const tpl = join(root, "targets/android");
const out = join(dest, "targets/android");
mkdirSync(out, { recursive: true });
cpSync(tpl, out, {
    recursive: true,
    filter: (src) => {
        const rel = src.slice(tpl.length);
        return !/[/\\](\.gradle|build|captures|\.idea)([/\\]|$)/.test(rel) &&
            !/local\.properties$/.test(rel) &&
            !/[/\\]assets[/\\]elur/.test(rel) && // assets son por build
            !/[/\\]\.kotlin[/\\]/.test(rel);
    },
});

// Sustituciones de identidad de app (ADR-0103 §2 — marcadores).
const ktsPath = join(out, "app/build.gradle.kts");
writeFileSync(ktsPath, readFileSync(ktsPath, "utf8")
    .replace('applicationId = "com.elur.universal"',
        `applicationId = "${appId}"`));

const stringsPath = join(out, "app/src/main/res/values/strings.xml");
writeFileSync(stringsPath, readFileSync(stringsPath, "utf8")
    .replace(">Elur Universal<", `>${appName}<`));

const manifestPath = join(out, "app/src/main/AndroidManifest.xml");
writeFileSync(manifestPath, readFileSync(manifestPath, "utf8")
    .replace('android:scheme="elur"', `android:scheme="${scheme}"`));

// local.properties nunca se copia — el SDK lo fija el entorno.
writeFileSync(join(dest, "README.md"), `# ${appName}

App Elur Universal — generada por \`elur create\` (ADR-0103).

- \`elur.app.json\` — identidad de app (applicationId, scheme, engine).
- \`src/entry.ts\` — composition root único (mountApp).
- \`targets/android/\` — proyecto nativo, tuyo; regenerable.
- \`bun install\` + \`bun ../<framework>/cli/elur.mjs build --target android --apk\`
  o configura el script equivalente en package.json.
- \`local.properties\` de Android con \`sdk.dir\` — no viaja en el scaffold.
`);

console.log(`[create] ${appName} → ${dest}`);
console.log(`  id=${appId} scheme=${scheme}://app — targets/android copiado`);
console.log(`  siguiente: bun install && elur doctor && elur build --target android`);
