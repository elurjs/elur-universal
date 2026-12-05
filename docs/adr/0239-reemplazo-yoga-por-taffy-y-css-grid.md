# ADR-0239 — Reemplazo de Yoga por Taffy tras una C-ABI agnóstica y soporte CSS Grid Level 1/2

- **Estado**: Aceptado (2026-12-05)
- **Alcance**: `native/layout/elur_layout.h`, `native/layout-taffy/`, `targets/{linux,android,windows}/`, `src/ir/{schema,catalog}.ts`, `src/backends/web/`, `src/ssr/`, `src/sdui/{oracle,wasmOracle}.ts`, `cli/{layout-oracle,layout-oracle-web,sdui}.mjs`, `tests/layout/corpus/css-grid.json`, `.github/workflows/`

## Contexto

Elur dependía de Meta Yoga 3.2.1 (`native/yoga/`, C++20) como motor de layout nativo y oráculo de geometría (`yoga_oracle` / `yoga_oracle.wasm`). Esta dependencia presentaba tres limitaciones estructurales:
1. **Solo Flexbox**: Yoga no soporta CSS Grid (`display: "grid"`, `fr`, `repeat()`, `minmax()`, `auto-fit`/`auto-fill`, spans de columnas/filas) ni CSS Block.
2. **Acoplamiento de hosts**: los hosts nativos (Linux GTK4, Android JNI, Windows WinUI 3) incluían directamente `<yoga/Yoga.h>`, impidiendo intercambiar el motor sin tocar el código de plataforma.
3. **Oráculo WASM pesado**: compilar Yoga C++20 con WASI producía un artefacto de ~2.9 MB con dependencias `wasi-sdk` (~200 MB en CI).

## Decisión

1. **Interfaz C-ABI común y agnóstica (`native/layout/elur_layout.h`)**:
   - Define un contrato C puro (`ElurLayoutTree*`, `ElurLayoutNode`, `elur_layout_*`) sin dependencias de Yoga ni de Rust en los consumidores.
   - Cubre ciclo de vida de nodos, jerarquía con hoisting transparente de `display:contents`, tabla normativa de estilos (`Flexbox L1` + `CSS Grid` + `Block` + `RTL` + bordes lógicos + `overflow`), hooks de medición (`ElurMeasureFn`) y baseline (`ElurBaselineFn`), `PointScaleFactor`, reset individual de claves e introspección (`elur_layout_engine_name`, `elur_layout_has_capability`).

2. **Reemplazo de Yoga por Taffy 0.14 (`native/layout-taffy/`)**:
   - Crate Rust (`staticlib` + `cdylib` + binario `layout_oracle`) que implementa tanto `elur_layout.h` como `elur_oracle.h` (ABI v2 con `elur_oracle_engine_id() = 2`).
   - Preserva el 100 % de los defaults del perfil L1 para Flexbox (`flexDirection: column`, `flexShrink: 0`, `alignContent: flex-start`, `boxSizing: border-box`, regla L1 de `aspectRatio`), y sigue la especificación W3C CSS Grid para contenedores `display: "grid"` (`alignContent` por defecto `normal` para paridad exacta con Chromium/Safari/Firefox).
   - El oráculo WASM (`wasm32-unknown-unknown`, cero imports WASI) pesa **~422 KB** (~7× menos que el oráculo Yoga WASI de 2.9 MB).
   - Renombrado generalizado a `layout_oracle` / `layout_oracle.wasm` manteniendo alias de compatibilidad `yoga_oracle` / `yoga_oracle.wasm` y override `ELUR_LAYOUT_ENGINE=yoga` para transición sin roturas.

3. **Soporte CSS Grid extremo a extremo**:
   - IR y catálogo (`src/ir/schema.ts`, `src/ir/catalog.ts`, `spec/catalog.v1.json`): nuevas claves `gridTemplateColumns`, `gridTemplateRows`, `gridAutoColumns`, `gridAutoRows`, `gridAutoFlow`, `gridColumn`, `gridRow`, `gridColumnStart`, `gridColumnEnd`, `gridRowStart`, `gridRowEnd`, `justifyItems`, `justifySelf`, `display: "grid" | "block"`.
   - Web DOM (`src/backends/web/index.ts`), SSR (`src/ssr/html-applicator.ts`) y oráculo SDUI (`src/sdui/oracle.ts`): manejo de claves unitless de líneas Grid y valores estructurados con paréntesis (`repeat(...)`, `minmax(...)`).
   - Hosts nativos migrados a `elur_layout.h` + `libelur_layout_taffy`: Linux GTK4 (`targets/linux/`), Android JNI QuickJS + Hermes (`targets/android/`), Windows WinUI 3 (`targets/windows/`).

## Consecuencias

- **Paridad certificada**: 31/31 casos L1 verificados diferencialmente contra Yoga C++ legacy (drift ≤ 0.5 px); 38/38 casos (31 L1 + 7 CSS Grid) con 0.00 px de drift entre CLI nativo y WASM 422 KB, y 7/7 casos CSS Grid certificados contra Chromium real (`layout-oracle-web.mjs`).
- **Independencia tecnológica**: Elur ya no depende de Meta Yoga ni de `wasi-sdk`; cualquier motor futuro se intercambia detrás de `elur_layout.h` sin modificar los aplicadores de plataforma ni el reconciliador.
