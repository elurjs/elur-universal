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
import { homedir } from "node:os";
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

// Dependencia del scaffold: semver publicado salvo --local (dev en el
// repo del framework — enlaza el checkout sin pasar por el registry).
const pkgVersion =
    JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const universalDep = args.includes("--local")
    ? `file:${root}` : `^${pkgVersion}`;

mkdirSync(join(dest, "src"), { recursive: true });

writeFileSync(join(dest, "package.json"), JSON.stringify({
    name: appName.toLowerCase().replace(/\s+/g, "-"),
    private: true,
    type: "module",
    scripts: {
        doctor: "elur doctor",
        dev: "elur dev --target web --app src/entry.ts",
        "dev:android": "elur dev --target android --app src/entry.ts",
        "build:web": "elur build --target web --app src/entry.ts",
        "build:android":
            "elur build --target android --apk --app src/entry.ts",
        "gen:routes": "elur gen-routes --app src/app",
        "sdui:catalog": "elur sdui catalog",
    },
    dependencies: { "@elurjs/universal": universalDep },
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
    // El tag ui ya devuelve { document, signals, handlers } (UIResult) —
    // mountApp lo consume tal cual; envolverlo anidaría document.document.
    return ui\`
        <column id="root" style=\${{ gap: 12, padding: 16 }}>
            <text as="h1">${appName}</text>
            <text>Contador: \${count}</text>
            <button @press=\${() => { count.value += 1; }}>
                <text>+ Incrementar</text>
            </button>
        </column>
    \`;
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
        return !/[/\\](\.gradle|build|captures|\.idea|\.cxx)([/\\]|$)/
            .test(rel) &&
            !/local\.properties$/.test(rel) &&
            !/[/\\]assets[/\\]elur/.test(rel) && // assets son por build
            !/[/\\]\.kotlin[/\\]/.test(rel) &&
            // tooling del repo — no de la app consumidora
            !/[/\\](benchmark|engines)([/\\]|$)/.test(rel) &&
            // artefactos Skia locales (gitignored, opt-in) — el cap
            // `skia` reporta false y el host degrada a Platform Views
            !/[/\\]skia-libs([/\\]|$)/.test(rel);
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

// El scaffold consumidor solo lleva :app — :engines:hermesvm (publicación
// AAR) y :benchmark (macrobenchmark) son tooling del repo del framework.
const settingsPath = join(out, "settings.gradle.kts");
writeFileSync(settingsPath, readFileSync(settingsPath, "utf8")
    .split("\n")
    .filter((l) => !/include\(":(engines|benchmark)/.test(l))
    .join("\n"));

// CMakeLists resuelve framework/native subiendo 6 niveles desde cpp/ —
// en una app consumidora native/ vive dentro del paquete instalado.
const cmakePath = join(out, "app/src/main/cpp/CMakeLists.txt");
writeFileSync(cmakePath, readFileSync(cmakePath, "utf8")
    .replace("${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../native",
        "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../node_modules/" +
        "@elurjs/universal/native"));

// local.properties nunca se copia del template — si el entorno de quien
// ejecuta `elur create` tiene SDK Android local, se genera apuntando a
// su ruta y queda cubierto por .gitignore.
const sdkCandidate = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    join(homedir(), "Android/Sdk"),
    join(homedir(), "Library/Android/sdk"),
].find((p) => p && existsSync(p));
if (sdkCandidate) {
    writeFileSync(
        join(out, "local.properties"),
        `sdk.dir=${sdkCandidate.replace(/\\/g, "\\\\")}\n`,
    );
}

writeFileSync(join(dest, ".gitignore"), `node_modules/
generated/
dist/
targets/web/dist/
targets/android/.gradle/
targets/android/**/build/
targets/android/app/.cxx/
targets/android/local.properties
targets/android/keystore/
targets/android/app/src/main/assets/elur*
`);

writeFileSync(join(dest, "README.md"), `# ${appName}

App Elur Universal — generada por \`elur create\` (ADR-0103).

## Setup

\`\`\`bash
bun install
bun run doctor            # verifica toolchain (SDK/NDK Android, engines)
\`\`\`

\`targets/android/local.properties\` con \`sdk.dir\` — el scaffold no lo
crea (ruta local de cada máquina).

## Desarrollo y build

\`\`\`bash
bun run dev               # web → targets/web/dist (abre dist/index.html)
bun run dev:android       # rebuild + push JS al device (app .dev instalada)
bun run build:web         # bundle web → targets/web/dist
bun run build:android     # assets JS/HBC/QJSC + APK debug
\`\`\`

## Estructura

- \`elur.app.json\` — identidad (name, applicationId, scheme, engine,
  surface: native|custom|auto).
- \`src/entry.ts\` — composition root único (\`mountApp\`).
- \`src/app.ts\` — pantalla raíz (template tag \`\` ui\`\` \`\` — IR declarativo).
- \`targets/android/\` — proyecto nativo propio: editable, regenerable.
  Los módulos de paquetes se reintegran en cada \`elur build\`
  (BEGIN/END ELUR MODULE SOURCES en app/build.gradle.kts).
`);

console.log(`[create] ${appName} → ${dest}`);
console.log(`  id=${appId} scheme=${scheme}://app — targets/android copiado`);
console.log(`  siguiente: bun install && elur doctor && elur build --target android`);
