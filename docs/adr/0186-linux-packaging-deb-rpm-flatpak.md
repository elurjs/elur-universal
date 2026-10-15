# ADR-0186: Linux fase 2 — paquetes nativos (deb/rpm/flatpak)

Fecha: 2026-10-15 · Estado: aceptado

## Contexto

La fase 1 del host Linux (ADR-0160…0181) cerró el runtime GTK4 con el
TCK de host 35/35 y plataforma 36/36. El packaging fase 2 entregó
AppDir→AppImage (ADR-0177); faltaban los formatos nativos de
distribución que §23.3 lista como cierre de la fase: `.deb`, `.rpm` y
Flatpak.

## Decisión

Un solo staging — el `AppDir` autocontenido que ya produce
`cli/package-linux.mjs` (binario + pila GTK4/GLib/Pango/libsoup por
`ldd`, loaders gdk-pixbuf con cache regenerada en runtime, módulos
GIO, fuentes, `.desktop` e icono) — y tres emisores que lo colocan en
el árbol del sistema:

- **`.deb`** (`--format deb`): `/opt/<name>/` con el AppDir completo +
  wrapper `usr/bin/<name>` → `AppRun` + `.desktop`/icono/metainfo de
  sistema + `DEBIAN/control` y `postinst` (update-desktop-database +
  icon cache, ambos `|| true`). Sin `Depends`: el paquete es
  autocontenido salvo glibc/servidor gráfico — la misma convención que
  el AppImage. Construido con `dpkg-deb --build --root-owner-group`
  (no exige root para empaquetar).
- **`.rpm`** (`--format rpm`): spec con `%install` desde staging +
  tarball `<name>-<ver>-staging.tar.gz` con el árbol `/opt`+`/usr`.
  `rpmbuild` no existe en el entorno de desarrollo — la receta queda
  generada con su comando documentado; construirla es `rpmbuild -ba
  --define "_sourcedir dist" dist/elur-<name>.spec`.
- **Flatpak** (`--format flatpak`): manifest `com.elur.<Title>.json`
  sobre `org.gnome.Platform` — el AppDir entra entero a `/app/<name>/`
  (AppRun calcula sus rutas desde su propio dir — no se puede re-raizar
  a `/app/bin`) y el comando del sandbox es un wrapper que lo invoca.
  `finish-args` mínimos: wayland/x11/ipc/network. `flatpak-builder` no
  existe en el entorno — el manifest + metainfo AppStream quedan
  generados con su comando documentado.

`--version` es la autoridad de versión del paquete (no se infiere del
binario). `--format all` emite los cuatro; sin `--format` el
comportamiento histórico (appimage→tarball fallback) no cambia.

## Verificación

- `.deb`: `dpkg-deb -I`/`-c` verifican control y árbol; extracción a
  directorio temporal + ejecución real del `AppRun` empaquetado sobre
  Xorg `:0` — el host GTK4 arranca y reporta `runtime: ir=10 dlAbi=11`
  con las libs empaquetadas (2026-10-15, Linux Mint 22.3).
- `.rpm`/`flatpak`: staging + receta verificados por estructura; la
  construcción con rpmbuild/flatpak-builder queda declarada pendiente
  — el entorno no tiene esas toolchains y la receta documenta el
  comando exacto. No se afirma conformidad que no se ejecutó.

## Consecuencias

`bun cli/package-linux.mjs --format all --version X.Y.Z` emite en
`dist/`: tarball/AppImage, `elur-<name>_X.Y.Z_amd64.deb`,
`elur-<name>.spec` + staging tarball, `com.elur.<Title>.json`. Linux
queda distribuible por los cuatro carriles estándar del escritorio.
