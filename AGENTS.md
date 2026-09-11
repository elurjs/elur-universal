# AGENTS — Elur Universal framework

Framework único (no monorepo de paquetes).

## Regla de oro de ubicación

- **`src/`** = código que corre DENTRO del motor JS (V8 / QuickJS-ng / Hermes).
  Organizado por capa: `ir/`, `transport/`, `reconciler/`, `router/`,
  `backends/<plataforma>/`, `adapters/`, `native/`.
- **`src/backends/<p>/`** = la mitad **JS** del aplicador de cada plataforma:
  - `backends/web/` — DisplayOp → mutaciones DOM (completo en JS).
  - `backends/android/` — DisplayOp → marshaling al host object `ElurBridge`
    (batching por frame + dispatch de handlers). La aplicación a Views es
    Kotlin y vive en `targets/android`.
  - Toda plataforma nueva = `src/backends/<p>/` (lado JS) + `targets/<p>/`
    (lado host). Nunca backend sin su par, nunca lógica de aplicación en `src/`
    fuera de `backends/`.
- **`targets/`** = código del host por plataforma (Kotlin/Gradle/CMake en
  android; html + entry en web) + el **entry composition root**
  (`entry.ts`/`main.ts`) que enchufa app + reconciler + backend.
- **`cli/`** = toolchain (gen-*, elur build). `examples/` = apps compartidas.
- **`tests/`** = unit (vitest) + parity/stress (qjs) + e2e (playwright).

## Comandos

Package manager: **bun** (npm falla aquí — bug de arborist con peers de vitest).

```bash
bun install
bun run typecheck      # tsc --noEmit
bun test               # vitest: node por defecto (fuerza DOM-free), jsdom por pragma
bun run test:parity    # tests/parity + tests/stress en QuickJS-ng real (qjs)
bun run gen:all        # signals + bundles → ES5 → HBC 96 (generated/)
bun run gen:es5        # Babel preset-env (ie 11) sobre generated/*.js
bun run gen:hbc        # hermesc -emit-binary -O sobre generated/*.es5.js
bun run gen:bundle     # genérico: bun cli/gen-bundle.mjs <entry> <out> --expose a,b
bun run build:web      # elur build --target web → targets/web/dist/
bun run build:android  # elur build --target android --apk → assets + APK
```

`QJS_BIN` env apunta al binario qjs; por defecto busca `../quickjs-ng/build/qjs`
(el clone de referencia upstream v0.16.2, compilar con `cmake -B build &&
cmake --build build`). `hermesc` viene de `hermes-compiler` npm — pin
`latest-v1` = Hermes 1.0.0, **HBC 99**. El runtime exige match exacto de
versión (BCProvider.cpp) — `libhermes.so` de `targets/android` debe ser
HBC 99 también (Phase 1). Bump de la dep = cambio de ABI → ADR obligatorio.

Android: `cd targets/android && ./gradlew assembleDebug`
(la task `compileHermesBytecode` corre `gen:hbc` como parte del build).

## Reglas de trabajo (obligatorias)

1. **Documentar todo.** Cada contrato lleva su spec en comentarios en el
   propio tipo (estilo PoC), citando ADR y sección del documento maestro.
   Nada de specs paralelas en markdown que se desincronicen.
2. **Probar todo.** Toda feature/contrato nuevo exige:
   - test unitario en `tests/unit` (vitest + jsdom), y
   - el mismo test corriendo en `tests/parity` bajo QuickJS-ng si el código
     es DOM-free (reconciler, router, transport, engine).
   - Medición = cifra + fecha + entorno; sin medición es promesa, no prueba.
3. **ADRs.** Todo cambio de contrato (IR, Display List ABI, vocabulario de
   eventos, tabla de rutas, manifiesto de módulos, NavStatePayload) requiere
   ADR nuevo en `docs/adr/` **y** bump de la versión correspondiente
   (`IR_VERSION`, `DL_ABI_VERSION`, `NATIVE_ABI_VERSION`, `NAV_STATE_VERSION`).
   También toda decisión de diseño no trivial (qué se eligió, alternativas
   descartadas y por qué) merece ADR.
4. **Decisión → documento.** Cuando se tome una decisión en conversación,
   queda registrada: en el comentario del contrato afectado y/o en el ADR.
5. **Commits sin marca de agua.** Nada de trailers de herramientas/agentes
   ("Generated with …", "Co-Authored-By: …"). Autor/committer: el del
   `git config` local, sin overrides.

## Convenciones

- Fuente de autoría: **TypeScript**. Los motores embebidos consumen la salida
  ES5/HBC generada por `cli/gen-*.mjs` — nunca TS directo.
- DOM-free obligatorio en `reconciler/`, `router/`, `engine/`, `transport/`:
  violarlo rompe QuickJS/Hermes. Tests de paridad lo verifican.
- APIs prohibidas en código embebido: `TextEncoder`, `TextDecoder`,
  `SharedArrayBuffer`, class fields, class expressions anónimas (Hermes).
- Cambios de contrato (IR, Display List, vocabulario de eventos, tabla de
  rutas) requieren ADR en `docs/adr/` y bump de `irVersion`/`abiVersion`.
- Backends (`src/backends/*`, `targets/*`) son aplicadores puros: reciben ops,
  no toman decisiones de estructura.

## Referencia

- Documento maestro: `../../Elur-Universal-Documento-Arquitectura-v4.1.pdf`
- PoC oráculo (no migrar código, sí tests): `../../PoC/`, `../../PoC_router/`
