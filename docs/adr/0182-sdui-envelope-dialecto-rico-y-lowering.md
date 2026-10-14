# ADR-0182: SDUI — envelope versionado, dialecto rico y lowering compartido

Fecha: 2026-10-14 · Estado: aceptado (núcleo implementado; manifiestos y
gateway quedan como trabajo pendiente declarado)

## Contexto

`docs/PENDIENTES.md` §11 registra la tensión SDUI ↔ rechazo estricto:
`createReconciler` exige `irVersion === IR_VERSION` (correcto para
bundles dentro del APK, inoperante servidor→flota heterogénea). El
documento de diseño `SDUI.md` (workspace, fuera del repo) propone la
arquitectura agente-compilador: documento IR rico versionado que se
verifica contra oráculos y se baja al perfil del cliente en un gateway.

La propiedad que hace ejecutable la propuesta sin relajar §7.5: el
dialecto rico **baja a `IRDocument` estándar antes del reconciler** —
`createReconciler` nunca ve `when`/`switch`/expression-AST. Un único
evaluador DOM-free corre en el cliente (al montar, conservando
reactividad) y, cuando exista, en el gateway (evaluación única a IR
estático para perfiles antiguos).

## Decisión

### Contrato nuevo: `SDUI_VERSION`

`src/sdui/envelope.ts` define `SDUI_VERSION = 1` y el tipo
`SduiEnvelope`: `{sdui, doc:{root:RichNode, handlers?}, signals?,
requires?, profile?, etag?, ttl?}`. Es un formato independiente del IR:
el lowering emite `IRDocument` al `IR_VERSION` vigente, por lo que
**`IR_VERSION` no bumpa** — el wire entre lowering y reconciler es el
contrato IR de siempre, ya versionado. Cambios incompatibles al envelope
o al vocabulario del dialecto bumpan `SDUI_VERSION` (misma disciplina:
ADR + bump).

Restricción heredada de ADR-0037 que el envelope impone a los autores
remotos: un documento **no puede declarar `kind:"js"`** — las funciones
no serializan. Los handlers remotos son `do`-blocks (intents como dato)
o descriptores `command`; el cliente materializa las closures al montar
desde el evaluador local.

### Expression-AST cerrado y total (`src/sdui/expr.ts`)

Vocabulario: literales, `ref`, `not`, `and`, `or`, `eq`, `neq`,
`lt`/`lte`/`gt`/`gte`, `add`/`sub`/`mul`/`div`/`mod`, `concat`, `if`,
`get`, `len`. Sin bucles, sin IO, sin `Date`/`random` — total y
determinista: `evalExpr` **nunca lanza**; errores de tipo producen
`null` y `ref` desconocido produce `null` (la validación estática lo
reporta antes). Límites estructurales: profundidad ≤ 24, ≤ 256 nodos —
`validateExpr` los exige estático, `evalExpr` los defiende en runtime.

`{ref:"result"}` lee el resultado del último intent `module` dentro de
un `do`-block (scope local de la invocación).

### `when`/`switch` — montado pero oculto, no destruido

Los wrappers son claves sobre objetos de nodo, no `IRNodeType` nuevos
(`switch` ya es el widget toggle):

- `{when: expr, then: nodo}` → el nodo bajado con `style.display`
  ligado a un computed derivado: `cond ? displayOriginal|"flex" : "none"`.
  El sub-árbol queda montado (conserva estado, coste cero en toggle) y
  reacciona a patches de signal sin re-enviar el documento.
- `{when: expr, then: n, else: n}` y `{switch: expr, cases, default?}`
  → wrapper `column` con cada rama ligada a su guardia. Es transparente
  porque Yoga ignora hijos `display:none`; documentado: solo una rama
  es visible a la vez.

La semántica elegida es **ocultar, no destruir** — deliberada:
destruir/recrear perdería estado local y obligaría a re-montar
sub-árboles por cada patch de signal. El coste es memoria de los
sub-árboles ocultos, acotado por el tamaño del documento.

### Intents (`do`-blocks, `src/sdui/intents.ts`)

`{module:"mod.cmd", args?, as?}` — invocación async al runtime de
módulos; resultado disponible como `ref:"result"` y en `set from:"result"`.
`{set:"sig", value?:expr, from?:"result"}` — escritura de signal.
`{emit:"name", args?}` — acción del registry de la app.
`{nav:"/path"|{path,params?}}` — navegación por callback inyectado.

Ejecución secuencial con `await`; un `module` que falla hace
`warnOnce` y **aborta el resto de la secuencia** (un `set` con un
resultado fallido sería escritura falsa). Target desconocido:
`warnOnce` + continuar — el documento no tumba la app.

### El lowering pass único (`src/sdui/lower.ts`)

`lowerDocument(rich, deps)` DOM-free `RichNode → {IRDocument, signals,
handlers}`: materializa `computed` derivados en el mapa de signals,
`{expr}` en text/props/style → `kind:"computed"` bindings, `do`-blocks
→ closures en el registry de handlers + descriptor `command`/`js`
local en `IRDocument.handlers`. Es el mismo código que correrá en el
gateway — la paridad del evaluador se certifica en el carril
`tests/parity` (qjs + Hermes + unit en V8).

### Manifiestos — pendiente declarado

Los intents validan hoy contra las `signals` declaradas y la forma del
AST; la validación contra **manifiestos declarativos de comandos y
acciones** (signaturas JSON-schema, permisos, disponibilidad por
plataforma, digest en el perfil del handshake) queda como siguiente
pieza — el gateway y el verificador estático la necesitan.

### Fuera de alcance (explícito)

`each` (cubierto por `list.renderItem` + `FieldRef`, ADR-0138),
statecharts, firma del envelope, servidor gateway, servidor MCP.
`Binding.kind:"expression"` **rechazado**: el lowering emite
`kind:"computed"` ya existente; el AST no entra al IR.

## Alternativas descartadas

- **Dialecto como IRNodeType / Binding nuevos**: contaminaría el IR con
  construcciones que el reconciler no entiende y exigiría bump con
  lectores viejos incapaces de ignorarlas semánticamente.
- **`when` = destroy/recreate**: pierde estado local y convierte cada
  toggle en re-montaje.
- **Expression strings parseadas**: vuelven el lenguaje analizable
  solo con un parser propio; el AST JSON se valida estructuralmente.

## Consecuencias

- `SDUI_VERSION` entra al set de versiones normativas; el envelope es
  contrato público.
- Un documento remoto malformado produce diagnósticos, nunca un throw
  tardío en el reconciler.
- Tests: `tests/unit/test-sdui-{expr,lower,intents}.test.ts` +
  `tests/parity/sdui-{expr,lower}.js` (mismo corpus, tres motores).
