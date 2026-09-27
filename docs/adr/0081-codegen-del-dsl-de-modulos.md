# ADR-0081 — Codegen del DSL cerrado de módulos (capa 4)

Estado: aceptado — implementa la capa 4 del contrato de módulos
(`docs/propuestas/modulos-nativos.md` §14.2). **Sin bump de ABI**: nada
del wire cambia; es tooling sobre el `NativeModuleDef` ya validado.
El def gana el campo opcional `types` (autoría, §6.2) y `elur.plugin.json`
espeja su nombre en `exports.types` — cambio aditivo de manifest.

## Contexto

El DSL de tipos (§6.2: primitivos, `?`, uniones literales, arrays,
"objetos anidados") estaba **definido en vocabulario pero no en
sintaxis ni implementación**: `Record<string, string>` era opaco — nada
lo parseaba y "objetos anidados" no tenía notación dentro de un string.
Además el binding `ElurI18nModule.kt` está escrito a mano sin nada que
verifique que implementa el def — la deriva JS↔host ya muerde con un
solo plugin, antes del tercero que §14.2 preveía como disparador.

La implementación encontró además un uso real no previsto por la
lectura literal: `stateModuleDef` usa `"StateSnapshot"` (ref nombrada
sin declarar) y `"StateSnapshot|null"` (unión con null) — payload
genuinamente opaco para el módulo de persistencia.

## Decisión

### Gramática (`src/native/specType.ts`)

Parser del DSL cerrado, fail-loud:

```text
type   := union suffix*
suffix := "?" | "[]"        — se pliega fuera→dentro:
                              "T?[]" array de T opcional · "T[]?" array opcional
union  := literal ("|" literal)* ("|" "null")?   → unión literal [nullable]
        | term ("|" "null")?                     → término [nullable]
term   := primitive | literal | "null" | ident
```

- `?` (sufijo) = **opcional** (campo ausente) ≠ `|null` = **nullable**
  (valor nulo presente) — se proyectan distinto (`k?: T` vs `T | null`).
- Uniones **solo literales** o `T|null`: `string|number`, `Foo|'a'` y
  `null` suelto son error del def.
- `ident` declarado en `def.types` → struct nombrado; no declarado →
  **referencia opaca** (payload JSON blob: proyecta `unknown`/`JSONObject`,
  mock emite `null`). Documenta intención sin comprometer estructura —
  es lo que `StateSnapshot` ya hacía.
- `bytes` proyecta referencia a recurso `{uri}`/`handleId` (D-K §4.1) —
  nunca base64 inline.
- `def.types?: Record<string, Record<string, string>>` — structs
  nombrados para "objetos anidados" (opción C estilo Pigeon: el objeto
  se *nombra*, no se embebe en el string). Campos referenciables entre
  sí (recursión legal: se proyecta a tipos nombrados).

`defineNativeModule` ahora parsea **toda** type-string del def
(commands, hostObjects props/methods, platformViews props, types) —
una spec malformada es error de definición, no sorpresa del codegen.

### Proyecciones (`src/native/codegen.ts`)

```bash
elur plugin codegen <defFile.ts> --lang ts|kotlin [--export N] [--pkg p] [--out f]
```

- **`generateTsApi`** — facade `<Name>Api` sentinel-aware sobre
  `ModuleEntry`: comandos con input/output tipados
  (`TypedInvocation<T> = Promise<T> & {cancel()}`), wrappers
  `<Obj>Object` sobre `HostObjectHandle` (props/métodos/`on<Evento>`
  tipados), método por `platformView` con `PlatformViewInit` tipado,
  `on<Evento>` por evento de módulo. Sentinel → comandos rechazan
  `unavailable` sin tocar el bridge; `platformView` mantiene su camino
  placeholder (§15).
- **`generateKotlinModule`** — esqueleto `Elur<Name>Module.kt`:
  `when`-dispatch completo (comandos + `<obj>/create|método` + `release`
  top-level), extracción de args por tipo (`getDouble`/`has→null`),
  `data class` con `fromJson` por `types`, `HandleTable` por hostObject
  + `onSessionEnd` (ADR-0079), `ElurEventSource`/`ElurPlatformViewSource`
  cuando el def los declara. Cuerpos `TODO` marcados — **scaffold, no
  implementación**.
- **`createModuleMock(def)`** — módulo host-side conforme para tests:
  responde defaults por shape del output (opcional omitido = conforme),
  `unknown_command` a lo no declarado, `unavailable/handle_invalid` a
  handles muertos, ciclo `create/release`/`onSessionEnd` por epoch.
  **Se deriva del def en runtime — no es artefacto**: nada puede derivar.

Los artefactos generados **no se commitean**: skeleton/facade son punto
de partida que el autor edita; commitearlos crearía deriva
mano-editada↔def sin sentido. El manifest sí se commitea porque lo
consume tooling (`plugin sync`).

## Alternativas descartadas

- **Objetos inline en el type-string** (`{k:"type"}` embebido): la
  notación JSON5-en-string es frágil de editar y sus errores apuntan
  dentro de un string. `types:` nombrado produce `data class`/`interface`
  reales — mejor salida y parser trivial.
- **Builders tipados (t.number().opt())**: segunda gramática de autoría;
  el def ya es literal TS JSON-serializable (D-A) — los strings ganan.
- **Mock como artefacto generado**: un mock.js emitido puede derivar del
  def; `createModuleMock` lo interpreta en runtime — deriva imposible.
- **Codegen completo estilo Pigeon** (Swift/C#/C++ + registro): el
  segundo host no existe — prematuro; la arquitectura (def → AST →
  proyección por lenguaje) ya lo permite.
- **Exigir que todo `ident` exista en `types`**: rompería el uso
  legítimo de payload opaco (`StateSnapshot`); la referencia opaca es
  semántica, no laxitud — el nombre documenta el contrato.

## Consecuencias

- El binding `ElurI18nModule.kt` escrito a mano queda cubierto: el
  esqueleto generado es el contrato que implementa (verificable por
  diff en cualquier momento con `elur plugin codegen --lang kotlin`).
- `plugin sync` ahora cubre `exports.types` — un struct renombrado
  deriva el manifest.
- Defs con type-strings inválidas que hoy pasaban `defineNativeModule`
  ahora lanzan — comportamiento fail-loud deseado (§6.1).
- El disparador de §14.2 ("con el tercer plugin") se anticipa por la
  deriva real def↔binding manual ya presente; el alcance se mantuvo
  mínimo (tres proyecciones, sin `plugin create` ni debugger).
