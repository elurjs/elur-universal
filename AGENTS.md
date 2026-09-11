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
