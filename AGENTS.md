# AGENTS — Elur Universal framework

Framework único (no monorepo de paquetes). Todo el código productivo vive en
`src/`; las shells por plataforma en `targets/`; el toolchain en `cli/`.

## Comandos

```bash
npm install
npm run typecheck      # tsc --noEmit
npm test               # vitest (unit, jsdom)
npm run test:parity    # mismos tests en QuickJS-ng real
npm run test:stress    # estrés (ops, heap, navegación)
npm run test:e2e       # Playwright (Chromium)
npm run gen:es5        # TS/ESNext → ES5 (Babel) para motores embebidos
npm run gen:hbc        # ES5 → HBC 96 (hermesc) para Hermes
```

Android: `cd targets/android && ./gradlew assembleDebug`
(la task `compileHermesBytecode` corre `gen:hbc` como parte del build).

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
