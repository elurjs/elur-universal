# ADR-0180 — Estrategia desktop: nativo en Linux, Windows, macOS y ChromeOS; D1/Tauri y D2 descartados

- Estado: aceptada
- Fecha: 2026-10-13

## Contexto

La estrategia original de desktop era bifásica: **D1** (Tauri v2 sobre el
backend DOM, etiquetado «empaquetado») como target rápido y **D2**
(host propio con QuickJS-ng + Skia + vistas del SO) como el nativo de
verdad, bloqueado por el renderer Skia. Esa bifurcación quedó obsoleta
cuando `targets/linux` aterrizó como host GTK4 **nativo** completo:
vistas del SO reales (GtkLabel/GtkButton/GtkEntry/GtkListView…), Yoga
compartido en `native/`, QuickJS-ng in-process, AT-SPI, eventos de gesto
y teclado con entrada real (ADR-0179), TCK de plataforma 29/29 y
AppImage. Linux **es** el desktop nativo que D2 prometía — sin esperar
a Skia, porque el renderer propio nunca fue requisito del modelo de
plataforma (Platform Views es el default normativo desde ADR-0009).

## Decisión

- **D1/Tauri descartado.** Un WebView del SO empaquetado valida el
  backend DOM, no el contrato nativo — y ya existe un host desktop
  nativo real. No habrá target `desktop` Tauri; la clave `desktop` de
  `PLATFORM_FILE_ORDER` queda como alias genérico.
- **Windows es el siguiente target desktop** (`targets/windows`,
  WinUI 3 / C++/WinRT / MSIX, QuickJS-ng con MSVC). Es el más caro de
  iteración: no cross-compila con mingw — requiere Windows real o
  runner `windows-*` de CI. El ABI `ElurBridge` llega ejercido por dos
  hosts nativos y la receta existe en
  `docs/propuestas/targets-nativos-nuevos.md` §3.3.
- **macOS y ChromeOS pendientes.** macOS comparte gran parte de la
  receta iOS (AppKit/UIKit, mismo runner `macos-*` del spike); ChromeOS
  se cubre por la vía Android (APK) o Linux, sin target propio por
  ahora.
- **Skia deja de ser requisito de plataforma.** Sigue siendo el
  renderer de `custom` con su promotion gate (§19.3), pero ya no
  bloquea ningún target.

## Consecuencias

- El orden de targets queda: Android + Web + **Linux** (implementados)
  → Windows (siguiente) → iOS spike → macOS → ChromeOS.
- Todas las menciones «Desktop D1 (Tauri)» / «Desktop D2» en el
  documento maestro, PENDIENTES, ESTADO, propuestas y planes se
  reescriben a esta estrategia.
- Se retira la fila Tauri de la tabla de dependencias (nunca fue
  dependencia real — no hay `Cargo.toml` ni `.tauri` en el árbol).

## Alternativas descartadas

- **Mantener D1 como target barato adicional**: dos vías desktop (DOM
  empaquetado + nativo) duplican el trabajo de certificación y la vía
  DOM no aporta evidencia sobre el contrato nativo — exactamente lo que
  D2 debía falsar y Linux ya falsó.
- **Esperar a Skia para el desktop nativo**: confundía medio con fin;
  Platform Views GTK4 demostró que el desktop nativo no necesita
  renderer propio.
