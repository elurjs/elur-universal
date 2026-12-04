# ADR-0237 — Puente Bidireccional IA ↔ Código (`elur sdui eject` y `elur sdui promote`)

- **Estado**: Aceptado (2026-12-04)
- **Bloque**: Fase 4 — `A8` (`docs/PROPUESTA-SDUI-A2UI-ESTANDAR-IA.md`)
- **Alcance**: `src/sdui/codegen.ts`, `cli/sdui.mjs`

## Contexto

En Elur Universal tanto `ui\`...\`` como SDUI y A2UI convergen al mismo `IRDocument` (IR_VERSION 10). Para eliminar cualquier riesgo de *lock-in* al prototipar pantallas en vivo con IA, los equipos deben poder congelar una superficie SDUI/A2UI a código TypeScript idiomático (`eject`) y promover plantillas declarativas `ui\`...\`` a envelopes SDUI semillas (`promote`).

## Decisión

1. **`ejectEnvelopeToTs` y `ejectA2uiToTs` (`src/sdui/codegen.ts`)**:
   - Recorren `SduiEnvelope` (o una secuencia `A2uiMessage[]` materializada por `createA2uiRenderer`) y emiten código TypeScript limpio y determinista:
     - Imports de `@elurjs/universal` (`signal`, `ui`).
     - Interfaz tipada de callbacks para cada `emit` descubierto en el árbol.
     - Declaración de `signal(...)` para `doc.signals` y estado inicial de `doc.machines`.
     - Plantilla `ui\`...\`` preservando `id`, `style`, `props`, `text`, `when`/`else`, `switch`, `list` y handlers `on:*`.

2. **`promoteUiSourceToEnvelope` (`src/sdui/codegen.ts`)**:
   - Parser DOM-free del subconjunto declarativo de TypeScript (`const x = signal(...)`, `ui\`<tag ...>...</tag>\``) que construye un `SduiEnvelope` v2 válido.
   - **Fail-closed**: si detecta lógica imperativa arbitraria (funciones/closures complejas, `while`/`for`, acceso a `window`/`document`), emite diagnósticos `sdui.promote.*` con sugerencias explícitas para convertirla en `signal` o `emit`.

3. **CLI y verificación de equivalencia**:
   - `elur sdui eject <file.json> [--out path.ts] [--name Screen]`
   - `elur sdui promote <file.ts> [--out screen.envelope.json] [--doc-id id] [--aud app]`
   - `checkEjectPromoteEquivalence(env)` valida que el round-trip `envelope → eject → promote → lowerDocument` preserva tipos de nodo, `id`s, textos, signals y emits.

## Consecuencias

- Cero dependencias de compilador externo en core (`src/sdui/codegen.ts` corre en QuickJS-ng / Hermes y Node/Bun).
- Los equipos pueden iterar con IA en vivo y congelar pantallas a Git en un comando sin reescritura manual.
