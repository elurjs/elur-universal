# ADR-0092 — `SharedRegionDecl` normalizado a type-strings del DSL

Estado: aceptado — 2026-09-30

## Contexto

El manifiesto de módulos (§6.2) describe sus superficies con un DSL de
type-strings (`"string"`, `"number?"`, `"'a' | 'b'"`, `{...}`, `T[]`) que
`specType.ts` parsea y `codegen.ts` traduce a TS/Kotlin. La declaración
de regiones de memoria compartida (`sharedMemory`, ADR-0082) era la
excepción: `SharedRegionDecl` era un literal-object TS

```ts
{ byteLength: number; mode: "plain" | "ring"; access: ...; workletSafe?: boolean }
```

que divergía del DSL en tres puntos concretos:

- `defineNativeModule` no podía validarla con `parseSpecType` — la
  región tenía validación ad-hoc duplicada.
- `elur.plugin.json` serializaba una forma distinta a la del resto del
  def → herramientas externas (plugin check, futuro IDE) veían dos DSLs.
- El codegen de Kotlin no podía derivar la decl de la región con la
  misma tubería que commands/events.

## Decisión

`SharedRegionDecl` pasa a `Record<string, string>` — un type-map del
mismo DSL:

```ts
sharedMemory: {
    frame: {
        byteLength: "number",
        mode: "'plain'",
        access: "'read' | 'write' | 'readWrite'",
        workletSafe: "boolean?",
    },
},
```

La validación en `defineNativeModule` usa `parseSpecType` y exige:

- `byteLength` obligatorio y exactamente `"number"`.
- `mode` solo `"'plain'"` — `"'ring'"` se rechaza fail-loud (ver
  ADR-0096).
- `access` ∈ `'read' | 'write' | 'readWrite'`; `workletSafe` ∈
  `boolean?`/ausente.
- Cualquier campo desconocido → error de validación.

## Consecuencias

- Bump `NATIVE_ABI_VERSION` 4→5 (parte 1 del bump; ver ADR-0093 para la
  otra mitad — ambos cambios viajan en la misma versión porque el ABI
  se revisa por constante única).
- Los `elur.plugin.json` de paquetes se regeneran con la forma
  type-map; `plugin sync` detecta la deriva como cualquier otro campo.
- Descartado: mantener el literal-object y añadir un traductor aparte
  — duplicaba validación y serialización para un DSL que ya existe.
