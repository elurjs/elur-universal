#!/usr/bin/env node
// cli/package-linux.mjs — empaqueta el host Linux como AppDir → AppImage
// (fase 2 de packaging, ADR-0159/0186).
//
//   bun cli/package-linux.mjs [--app elurMareas.js] [--name mareas]
//         [--title Mareas] [--out dist] [--no-appimage]
//         [--version 1.2.3] [--format appimage|deb|rpm|flatpak|all]
//
// Formatos (ADR-0186): `appimage` es el default histórico; `deb` se
// construye con dpkg-deb (verificable sin root); `rpm` emite
// <name>.spec + tarball de staging listo para `rpmbuild -ba`; `flatpak`
// emite el manifest + metainfo para `flatpak-builder`. `--format all`
// emite los cuatro. rpm/flatpak requieren su toolchain — sin él se
// generan receta + staging y el aviso lo dice (nunca silencio).
//
// El AppDir lleva: binario + toda la pila GTK4/GLib/Pango/libsoup (ldd
// menos la lista de sistema), loaders de gdk-pixbuf con su cache
// regenerado a rutas AppDir, módulos gio (TLS/proxy), el bundle JS +
// signals + generated/fonts, un .desktop conforme a freedesktop y un
// icono PNG. AppRun fija LD_LIBRARY_PATH/GDK_PIXBUF_MODULE_FILE/
// GIO_EXTRA_MODULES y arranca el host sobre el bundle empaquetado.
//
// appimagetool: $ELUR_APPIMAGETOOL o el binario en PATH — sin él se
// produce AppDir + tarball .tar.gz con install.sh (misma payload).

import {
    existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync,
    cpSync, readdirSync, rmSync, chmodSync,
} from "node:fs";
import { execSync, spawnSync } from "node:child_process";
import { resolve, join, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { findLinuxHostBin } from "./lib-platforms.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const project = process.cwd();
const args = process.argv.slice(2);
const opt = (n, d) =>
    args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d;
const has = (n) => args.includes(`--${n}`);

const BUNDLE = opt("app", existsSync(join(project, "generated/elurApp.js")) ? "elurApp.js" : "elurMareas.js");
const NAME = opt("name", BUNDLE.replace(/\.js$/, "").toLowerCase());
const TITLE = opt("title", "Elur " + NAME);
const OUT = resolve(opt("out", join(project, "dist")));
const HOST = findLinuxHostBin(project, root) ?? join(root, "targets/linux/build/elur-linux");
const GEN = existsSync(join(project, "generated", BUNDLE))
    ? join(project, "generated")
    : join(root, "generated");
const APPIMAGETOOL =
    process.env.ELUR_APPIMAGETOOL ??
    spawnSync("which", ["appimagetool"], { encoding: "utf8" }).stdout.trim();

if (!existsSync(HOST)) {
    console.error("[pkg-linux] sin binario — corre el build de targets/linux");
    process.exit(1);
}
if (!existsSync(join(GEN, BUNDLE))) {
    console.error(`[pkg-linux] generated/${BUNDLE} no existe — ` +
        `genera el bundle primero (--app <otro.js> para otro)`);
    process.exit(1);
}

// Libs que NUNCA se empaquetan: la base del sistema (glibc y cía) —
// convención AppImage; empaquetarlas rompe hosts con glibc distinta.
const SYS_LIBS = new Set([
    "linux-vdso.so.1", "ld-linux-x86-64.so.2", "libc.so.6", "libm.so.6",
    "libpthread.so.0", "libdl.so.2", "librt.so.1", "libutil.so.1",
    "libresolv.so.2", "libnsl.so.1", "libnss_compat.so.2",
    "libnss_dns.so.2", "libnss_files.so.2", "libz.so.1",
]);

const appDir = join(OUT, `${NAME}.AppDir`);
rmSync(appDir, { recursive: true, force: true });
for (const d of [
    "usr/bin", "usr/lib", "usr/share/elur/generated",
    "usr/lib/gdk-pixbuf-2.0/2.10.0/loaders",
    "usr/lib/gio/modules", "usr/share/applications",
    "usr/share/icons/hicolor/256x256/apps",
]) mkdirSync(join(appDir, d), { recursive: true });

copyFileSync(HOST, join(appDir, "usr/bin/elur-linux"));
chmodSync(join(appDir, "usr/bin/elur-linux"), 0o755);

// 1. Libs del binario (ldd → rutas absolutas).
const ldd = spawnSync("ldd", [HOST], { encoding: "utf8" }).stdout;
const libPaths = new Set();
for (const m of ldd.matchAll(/=>\s+(\/\S+\.so\S*)/g)) libPaths.add(m[1]);
for (const m of ldd.matchAll(/^\s*(\/\S+\.so\S*)\s+\(/gm)) libPaths.add(m[1]);
let bundled = 0, skipped = [];
for (const p of libPaths) {
    const base = basename(p);
    if (SYS_LIBS.has(base)) { skipped.push(base); continue; }
    copyFileSync(p, join(appDir, "usr/lib", base));
    bundled++;
}
console.log(`[pkg-linux] libs: ${bundled} empaquetadas, ${skipped.length} de sistema`);

// 2. Loaders gdk-pixbuf + cache con rutas reescritas a $APPDIR — sin el
//    cache los gdk_texture_new_from_bytes/file no decodifican nada.
const loaderSrc = "/usr/lib/x86_64-linux-gnu/gdk-pixbuf-2.0/2.10.0/loaders";
const loaderDst = join(appDir, "usr/lib/gdk-pixbuf-2.0/2.10.0/loaders");
if (existsSync(loaderSrc)) {
    for (const f of readdirSync(loaderSrc)) {
        if (f.endsWith(".so")) copyFileSync(join(loaderSrc, f), join(loaderDst, f));
    }
    // gdk-pixbuf no expande variables en loaders.cache — rutas
    // absolutas requeridas. AppRun lo regenera en primer arranque con
    // el binario query-loaders empaquetado (patrón linuxdeploy).
    const queryBin = [
        spawnSync("which", ["gdk-pixbuf-query-loaders-64"],
            { encoding: "utf8" }).stdout.trim(),
        "/usr/lib/x86_64-linux-gnu/gdk-pixbuf-2.0/gdk-pixbuf-query-loaders",
        "/usr/lib/gdk-pixbuf-2.0/gdk-pixbuf-query-loaders",
    ].find((p) => p && existsSync(p));
    if (queryBin) {
        copyFileSync(queryBin,
            join(appDir, "usr/bin/gdk-pixbuf-query-loaders"));
        chmodSync(join(appDir, "usr/bin/gdk-pixbuf-query-loaders"), 0o755);
    } else {
        console.warn("[pkg-linux] sin gdk-pixbuf-query-loaders — " +
            "imágenes remotas pueden no decodificar en el AppImage");
    }
    console.log(`[pkg-linux] gdk-pixbuf: ${readdirSync(loaderDst).length} loaders (cache en runtime)`);
}

// 3. Módulos gio (TLS para https, proxy). glib-networking si existe.
const gioSrc = "/usr/lib/x86_64-linux-gnu/gio/modules";
const gioDst = join(appDir, "usr/lib/gio/modules");
let gioCount = 0;
if (existsSync(gioSrc)) {
    for (const f of readdirSync(gioSrc)) {
        if (/^libgio/.test(f) && f.endsWith(".so")) {
            copyFileSync(join(gioSrc, f), join(gioDst, f));
            gioCount++;
        }
    }
}
// Sus deps transitivas (p.ej. gnutls entero) también viajan.
{
    const again = new Set();
    for (const f of readdirSync(gioDst)) {
        const d = spawnSync("ldd", [join(gioDst, f)], { encoding: "utf8" }).stdout;
        for (const m of d.matchAll(/=>\s+(\/\S+\.so\S*)/g)) again.add(m[1]);
    }
    for (const p of again) {
        const b = basename(p);
        if (SYS_LIBS.has(b) || existsSync(join(appDir, "usr/lib", b))) continue;
        copyFileSync(p, join(appDir, "usr/lib", b));
        bundled++;
    }
}
console.log(`[pkg-linux] gio modules: ${gioCount} (+deps transitivas)`);

// 4. Bundle + signals + fuentes generadas.
cpSync(GEN, join(appDir, "usr/share/elur/generated"), { recursive: true });

// 5. Icono: PNG 256 simple con la marca (PIL); si no hay PIL, 1px fallback.
const iconDst = join(appDir, `usr/share/icons/hicolor/256x256/apps/${NAME}.png`);
const ic = spawnSync("python3", ["-c", `
from PIL import Image, ImageDraw
im = Image.new('RGBA', (256,256), (20,80,160,255))
d = ImageDraw.Draw(im)
d.rounded_rectangle([28,28,228,228], radius=40, fill=(255,255,255,255))
d.ellipse([84,84,172,172], fill=(20,80,160,255))
im.save('${iconDst}')
`]);
if (ic.status !== 0) {
    writeFileSync(iconDst, Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64"));
}
// AppRun + .desktop requieren el icono en la raíz del AppDir también.
copyFileSync(iconDst, join(appDir, `${NAME}.png`));
copyFileSync(iconDst, join(appDir, ".DirIcon"));

// 6. .desktop conforme a freedesktop + AppRun.
const desktop = `[Desktop Entry]
Type=Application
Name=${TITLE}
Exec=${NAME} %U
Icon=${NAME}
Categories=Development;
Terminal=false
StartupNotify=true
`;
writeFileSync(join(appDir, `${NAME}.desktop`), desktop);
writeFileSync(join(appDir, "usr/share/applications", `${NAME}.desktop`), desktop);

// metainfo AppStream — flatpak lo exige; en AppDir es inerte.
const APP_ID = `com.elur.${TITLE.replace(/[^A-Za-z0-9]/g, "")}`;
mkdirSync(join(appDir, "usr/share/metainfo"), { recursive: true });
writeFileSync(join(appDir, `usr/share/metainfo/${APP_ID}.metainfo.xml`),
    `<?xml version="1.0" encoding="UTF-8"?>
<component type="desktop-application">
  <id>${APP_ID}</id>
  <name>${TITLE}</name>
  <summary>Elur Universal GTK4 host — ${NAME}</summary>
  <metadata_license>Apache-2.0</metadata_license>
  <project_license>Apache-2.0</project_license>
  <launchable type="desktop-id">${NAME}.desktop</launchable>
</component>
`);

const appRun = `#!/bin/sh
# AppRun — entorno autocontenido del AppDir.
APPDIR="$(cd "$(dirname "$0")" && pwd)"
export LD_LIBRARY_PATH="$APPDIR/usr/lib"
export GIO_EXTRA_MODULES="$APPDIR/usr/lib/gio/modules"

# loaders.cache: gdk-pixbuf exige rutas absolutas y no expande env —
# se regenera en cache de usuario (primer arranque o tras mover el
# AppDir). Sin él, gdk_texture_new_from_* no decodifica ningún formato.
PIXDIR="$APPDIR/usr/lib/gdk-pixbuf-2.0/2.10.0/loaders"
CACHE_DIR="\${XDG_CACHE_HOME:-$HOME/.cache}/${NAME}"
CACHE="$CACHE_DIR/loaders.cache"
if [ ! -f "$CACHE" ] || [ "$PIXDIR" -nt "$CACHE" ]; then
    mkdir -p "$CACHE_DIR"
    "$APPDIR/usr/bin/gdk-pixbuf-query-loaders" "$PIXDIR"/*.so \\
        > "$CACHE" 2>/dev/null || rm -f "$CACHE"
fi
[ -f "$CACHE" ] && export GDK_PIXBUF_MODULE_FILE="$CACHE"
export GDK_PIXBUF_MODULEDIR="$PIXDIR"

exec "$APPDIR/usr/bin/elur-linux" \\
    --dir "$APPDIR/usr/share/elur/generated" \\
    --app "${BUNDLE}" \\
    --title "${TITLE}" "$@"
`;
writeFileSync(join(appDir, "AppRun"), appRun);
chmodSync(join(appDir, "AppRun"), 0o755);

// 7. AppImage vía appimagetool, o tarball + install.sh como fallback.
mkdirSync(OUT, { recursive: true });
const stamp = new Date().toISOString().slice(0, 10);
let produced;
if (APPIMAGETOOL && !has("no-appimage")) {
    const img = join(OUT, `${TITLE.replaceAll(" ", "-")}-x86_64.AppImage`);
    const r = spawnSync(APPIMAGETOOL, [appDir, img],
        { encoding: "utf8", env: { ...process.env, ARCH: "x86_64" } });
    if (r.status === 0 && existsSync(img)) {
        chmodSync(img, 0o755);
        produced = img;
        console.log(`[pkg-linux] AppImage → ${img}`);
    } else {
        console.warn(`[pkg-linux] appimagetool falló (${r.status}) — tarball`);
        console.warn(r.stderr?.slice(-400) ?? "");
    }
}
if (!produced) {
    const tar = join(OUT, `${NAME}-${stamp}-linux-x86_64.tar.gz`);
    const install = `#!/bin/sh
# Instala ${TITLE} en ~/.local (sin root): binario+libs en
# ~/.local/share/${NAME} y el .desktop en ~/.local/share/applications.
set -e
DEST="$HOME/.local/share/${NAME}"
APPS="$HOME/.local/share/applications"
mkdir -p "$DEST" "$APPS"
cp -a AppDir/. "$DEST/"
sed "s|^Exec=.*|Exec=$DEST/AppRun %U|" "$DEST/${NAME}.desktop" \\
    > "$APPS/${NAME}.desktop"
echo "${TITLE} instalado en $DEST — entry: $APPS/${NAME}.desktop"
`;
    writeFileSync(join(OUT, "install.sh"), install);
    chmodSync(join(OUT, "install.sh"), 0o755);
    execSync(`tar -czf "${tar}" -C "${OUT}" ${NAME}.AppDir install.sh`);
    rmSync(join(OUT, "install.sh"));
    produced = tar;
    console.log(`[pkg-linux] tarball → ${tar}`);
}
console.log(`[pkg-linux] ${NAME}.AppDir listo — prueba directa: ${appDir}/AppRun`);

// ── Fase 2 (ADR-0186) — paquetes nativos sobre el mismo staging ─────
//
// El AppDir es el árbol autocontenido común; cada formato lo coloca en
// /opt/<name>/ con un wrapper en PATH y el .desktop del sistema. La
// autoridad de la versión es el argumento --version (el paquete no
// la inventa del binario).
const VERSION = opt("version", "1.0.0");
const FORMATS = (opt("format", "appimage") === "all"
    ? ["appimage", "deb", "rpm", "flatpak"]
    : opt("format", "appimage").split(","));

/** Árbol /opt + /usr común a deb/rpm/flatpak — devuelve su raíz. */
function stagedRoot(tag) {
    const stage = join(OUT, `${NAME}-${tag}-root`);
    rmSync(stage, { recursive: true, force: true });
    for (const d of [
        `opt/${NAME}`, "usr/bin",
        "usr/share/applications",
        "usr/share/icons/hicolor/256x256/apps",
        `usr/share/metainfo`,
    ]) mkdirSync(join(stage, d), { recursive: true });
    cpSync(appDir, join(stage, `opt/${NAME}`), { recursive: true });
    writeFileSync(join(stage, `usr/bin/${NAME}`), `#!/bin/sh
# ${TITLE} — wrapper del AppDir instalado (ADR-0186).
exec /opt/${NAME}/AppRun "$@"
`);
    chmodSync(join(stage, `usr/bin/${NAME}`), 0o755);
    writeFileSync(join(stage, `usr/share/applications/${NAME}.desktop`),
        `[Desktop Entry]
Type=Application
Name=${TITLE}
Exec=${NAME} %U
Icon=${NAME}
Categories=Development;
Terminal=false
StartupNotify=true
`);
    copyFileSync(iconDst,
        join(stage, `usr/share/icons/hicolor/256x256/apps/${NAME}.png`));
    // metainfo del AppDir + bloque <releases> del paquete.
    writeFileSync(join(stage, `usr/share/metainfo/${APP_ID}.metainfo.xml`),
        readFileSync(
            join(appDir, `usr/share/metainfo/${APP_ID}.metainfo.xml`),
            "utf8")
            .replace("</component>",
                `  <releases><release version="${VERSION}" ` +
                `date="${stamp}"/></releases>\n</component>`));
    return stage;
}

// .deb — verificable sin root (dpkg-deb --build / -c / -I).
if (FORMATS.includes("deb")) {
    const pkg = join(OUT, `elur-${NAME}_${VERSION}_amd64`);
    rmSync(pkg, { recursive: true, force: true });
    const stage = stagedRoot("deb");
    for (const top of ["opt", "usr"]) cpSync(join(stage, top), join(pkg, top), { recursive: true });
    rmSync(stage, { recursive: true, force: true });
    mkdirSync(join(pkg, "DEBIAN"), { recursive: true });
    chmodSync(join(pkg, "DEBIAN"), 0o755);
    writeFileSync(join(pkg, "DEBIAN/control"),
        `Package: elur-${NAME}
Version: ${VERSION}
Section: utils
Priority: optional
Architecture: amd64
Maintainer: Elur Universal <noreply@elur.local>
Description: ${TITLE} — host GTK4 autocontenido de Elur Universal.
 Incluye la pila GTK4/GLib/Pango empaquetada; solo exige la glibc y el
 servidor gráfico del sistema (X11 o Wayland).
`);
    writeFileSync(join(pkg, "DEBIAN/postinst"), `#!/bin/sh
set -e
update-desktop-database -q 2>/dev/null || true
gtk-update-icon-cache -q /usr/share/icons/hicolor 2>/dev/null || true
`);
    chmodSync(join(pkg, "DEBIAN/postinst"), 0o755);
    const deb = `${pkg}.deb`;
    const r = spawnSync("dpkg-deb", ["--build", "--root-owner-group", pkg, deb],
        { encoding: "utf8" });
    if (r.status === 0 && existsSync(deb)) {
        console.log(`[pkg-linux] .deb → ${deb}`);
    } else {
        console.error(`[pkg-linux] dpkg-deb falló (${r.status}): ${r.stderr ?? ""}`);
        process.exitCode = 1;
    }
}

// .rpm — spec + tarball de staging; la construcción exige rpmbuild
// (ausente en este entorno → la receta queda con su comando).
if (FORMATS.includes("rpm")) {
    const stage = stagedRoot("rpm");
    const tarName = `elur-${NAME}-${VERSION}-staging.tar.gz`;
    const tarPath = join(OUT, tarName);
    execSync(`tar -czf "${tarPath}" -C "${stage}" opt usr`);
    const spec = join(OUT, `elur-${NAME}.spec`);
    writeFileSync(spec, `Name:           elur-${NAME}
Version:        ${VERSION}
Release:        1%{?dist}
Summary:        ${TITLE} — host GTK4 autocontenido de Elur Universal
License:        Apache-2.0
BuildArch:      x86_64
Source0:        ${tarName}
# El staging lleva la pila GTK4 empaquetada — solo exige glibc y el
# servidor gráfico del sistema.
AutoReqProv:    no

%description
${TITLE} — host nativo Linux (GTK4) de Elur Universal, autocontenido.

%prep
%setup -q -n .

%build
# nada que compilar — el staging es binario

%install
mkdir -p %{buildroot}
cp -a opt usr %{buildroot}/

%files
/opt/${NAME}
/usr/bin/${NAME}
/usr/share/applications/${NAME}.desktop
/usr/share/icons/hicolor/256x256/apps/${NAME}.png
/usr/share/metainfo/${APP_ID}.metainfo.xml
`);
    console.log(`[pkg-linux] .rpm receta → ${spec} + ${tarPath}`);
    console.log(`[pkg-linux]   construir: rpmbuild -ba --define "_sourcedir ${OUT}" ${spec}`);
}

// Flatpak — manifest + metainfo; la construcción exige flatpak-builder
// (ausente en este entorno → la receta queda con su comando).
if (FORMATS.includes("flatpak")) {
    const manifest = join(OUT, `${APP_ID}.json`);
    writeFileSync(manifest, JSON.stringify({
        "app-id": APP_ID,
        runtime: "org.gnome.Platform",
        "runtime-version": "47",
        sdk: "org.gnome.Sdk",
        command: NAME,
        "finish-args": [
            "--socket=wayland", "--socket=fallback-x11",
            "--share=ipc", "--share=network",
        ],
        modules: [{
            name: `elur-${NAME}`,
            buildsystem: "simple",
            // El AppDir exige su $APPDIR propio (AppRun calcula rutas
            // relativas a él) — entra entero en /app/<name>/ y el
            // comando del sandbox es un wrapper que lo invoca.
            "build-commands": [
                `mkdir -p /app/${NAME} && cp -r . /app/${NAME}/`,
                `install -D -m755 /dev/stdin /app/bin/${NAME} <<'EOF'\n` +
                `#!/bin/sh\nexec /app/${NAME}/AppRun "$@"\nEOF`,
                `install -Dm644 ${NAME}.desktop ` +
                `/app/share/applications/${APP_ID}.desktop`,
                `sed -i 's|^Exec=.*|Exec=${NAME} %U|' ` +
                `/app/share/applications/${APP_ID}.desktop`,
                `install -Dm644 ${NAME}.png ` +
                `/app/share/icons/hicolor/256x256/apps/${APP_ID}.png`,
                `install -Dm644 usr/share/metainfo/` +
                `${APP_ID}.metainfo.xml ` +
                `/app/share/metainfo/${APP_ID}.metainfo.xml`,
            ],
            sources: [{ type: "dir", path: appDir }],
        }],
    }, null, 2) + "\n");
    console.log(`[pkg-linux] flatpak manifest → ${manifest}`);
    console.log(`[pkg-linux]   construir: flatpak-builder --repo=repo ` +
        `build-dir ${manifest} && flatpak build-bundle repo ` +
        `${APP_ID}.flatpak ${APP_ID}`);
}

