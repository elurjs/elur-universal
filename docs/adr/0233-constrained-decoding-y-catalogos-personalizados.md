# ADR-0233 — Constrained Decoding (`elur sdui schema` / `sdui_schema`) y Catálogos Personalizados Firmados (`defineCatalogComponent`, `SignedCatalogManifest`)

Fecha: 2026-12-04 · Estado: aceptado

## Contexto

Los LLMs que consumían `sdui_catalog` como texto libre seguían propensos a alucinar tipos de nodos, props en kebab-case o estructuras inválidas, forzando rondas de corrección con mayor latencia y consumo de tokens. Además, equipos de producto necesitan exponer sus propios componentes nativos de marca sin abrir la puerta a código arbitrario.

## Decisión

1. **Compilador de Gramáticas y Structured Outputs (`src/sdui/schemaCompiler.ts`)**:
   - `compileSduiSchema` compila `A2UI_COMPONENTS`, `STRICT_FLEXBOX_KEYS` (estrictamente camelCase) y catálogos custom del proyecto a:
     - `json-schema` (Draft 2020-12 estricto, `additionalProperties: false`, lista plana A2UI sin recursión arbórea)
     - `openai` (Structured Outputs `json_schema` strict)
     - `anthropic` (Tool `input_schema`)
     - `gemini` (`responseSchema` normalizado)
     - `gbnf` (gramática llama.cpp para inferencia local)
   - Expuesto vía CLI (`elur sdui schema --format ...`) y tool MCP (`sdui_schema`).
2. **Catálogos Personalizados Firmados (`src/sdui/customCatalog.ts`)**:
   - `SignedCatalogManifest` firmado con Ed25519 bajo el dominio `elur.catalog.v1\0`.
   - `defineCatalogComponent` y `createCatalogRegistry` permiten registrar componentes de marca con esquema de props, `allowedParents`/`allowedChildren` y `fallback` declarativo para clientes antiguos.

## Consecuencias

- Los modelos (nube o locales) producen A2UI v1.0 sintácticamente válido en el primer intento.
- Los equipos combinan componentes nativos propios con composición dinámica de agentes IA bajo verificación Ed25519.
