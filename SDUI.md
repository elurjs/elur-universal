# SDUI en Elur Universal — qué se pensó y cómo podría funcionar

Documento de diseño prospectivo. **Nada aquí es contrato vigente** — la
decisión sigue abierta en `docs/PENDIENTES.md` (§11: «Tensión SDUI ↔
rechazo estricto») y la propia nota advierte que definir el protocolo sin
un consumidor real contradice la regla de congelar especulación. Este
archivo recopila lo ya decidido (en el código y los ADRs) y el espacio de
diseño, para que la decisión futura parta de hechos y no de memoria.

## 1. Qué es SDUI aquí

Server-Driven UI: el servidor entrega la **estructura** de una pantalla en
runtime en vez de empaquetarla compilada en el bundle. El cliente nativo
la interpreta y la renderiza con el mismo pipeline local. El valor de
negocio clásico: cambiar pantallas sin release de store, personalización
por segmento, A/B, superficies administradas remotamente.

Lo importante para Elur: SDUI **no** significa «el servidor manda
JavaScript». Significa «el servidor manda datos que describen UI».

## 2. Lo que ya está decidido (y favorece a SDUI)

El framework acumuló decisiones que, sin proponérselo como feature,
construyeron exactamente el prerrequisito de SDUI — un árbol de UI que es
**dato puro**:

### 2.1 El IR es serializable por contrato (ADR-0037, F12)

`IRDocument` es `JSON.stringify`-seguro. Mandato explícito: «IR sin
funciones». Cuando `repeat()` rompía esa promesa (la factory era una
closure dentro del IR), ADR-0037 lo corrigió separando blueprint/runtime:

> «el IR describe estructura y referencias; el runtime posee los
> closures» — y la consecuencia registrada: «SDUI futuro puede mandar
> blueprints + resolver factories registradas en cliente».

`src/ir/schema.ts` incluso comenta campos con el consumidor SDUI en
mente: `IRNode.id` existe para «dev, debugging, **SDUI**», y hay una nota
de diseño: «capabilities … vive en el **envelope SDUI**/transporte
(A.6.5)». El envelope nunca se definió — quedó como deuda intencional.

### 2.2 Handlers por nombre, no por función

`UIResult` ya separa `document` (dato) de `handlers` (mapa
`nombre → función`). El nodo declara `events: {press: {handler: "h3"}}` —
una referencia por string, no el closure. Y `HandlerDescriptor.kind` ya
prevé tres clases: `"js"` (hilo principal), `"command"` (llamada a módulo
nativo), `"worklet"` (hilo UI). Un documento remoto encaja directo: el
servidor describe `handlers: {…: {kind:"command"}}` o nombres de acción,
y el cliente resuelve contra un registry propio.

### 2.3 Signals por nombre → actualización parcial gratis

Los bindings referencian signals **por nombre**
(`{kind:"signal", signal:"s7"}`). Eso habilita el patrón SDUI más
valioso sin mandar el árbol dos veces: el servidor entrega el documento
una vez y después solo empuja **valores de signal** (por SSE/WebSocket o
polling); la UI cliente se re-renderiza reactivamente. El mecanismo de
suscripción ya existe para módulos (`__elur_module_event`).

### 2.4 Descubrimiento de capacidades ya existe

`versions()` en `src/backends/native` ya devuelve
`{ir, dlAbi, nav, engine, bridgeAbi, hostBridgeAbi, caps:{…}}` y el
handshake de módulos negocia `hello.capabilities`. El servidor SDUI
necesita exactamente eso: saber qué vocabulario entiende este cliente
antes de mandarle nodos.

### 2.5 Precedente de ventana de versiones

`STATE_SNAPSHOT_VERSION`/`NAV_STATE_VERSION` ya resuelven compatibilidad
con una **ventana `[MIN, CURRENT]`** + descarte con log (ADR-0151), y los
campos aditivos viajan sin bump. Es el patrón que un SDUI necesita
aplicado al IR.

## 3. La tensión abierta (§7.5)

La política de compatibilidad vigente es **rechazo estricto**:

| Contrato | Regla hoy |
|---|---|
| `IR_VERSION` bundle ≠ host | `createReconciler` hace `throw` (reconciler.ts) |
| Opcode desconocido en blob | error de protocolo, fail-fast |
| ABI de módulo ≠ | error explícito en mount |
| Op semántico desconocido | **excepción**: subconjunto tolerado (aditivo por diseño) |

Eso es correcto para un bundle que viaja **dentro** del APK — misma
versión siempre. Pero SDUI introduce la «Capa 8»: un servidor hablando
con una flota de clientes en versiones heterogéneas. Ahí el rechazo
estricto es inoperable: o el servidor congela su vocabulario en el mínimo
de la flota, o cada documento nuevo tumba a los clientes viejos.

Las opciones en la mesa:

- **Ventana aditiva sobre IR** — el envelope lleva `irVersion`; el
  cliente acepta `[MIN, CURRENT]` como los snapshots. Campos/nodos nuevos
  = aditivos (el cliente ignora lo que no conoce *con warn afirmado*, no
  silencio); rupturas = bump. Choca con «un host que no entiende un campo
  lo interpretaría mal» — el matiz sería: aditivo solo si ignorarlo es
  seguro (nodo desconocido → no se crea + warn, igual que platform-view
  sin factory hoy).
- **Negociación por capabilities** — el cliente declara su vocabulario
  (tipos de nodo, props, eventos) y el servidor solo emite documentos
  compatibles. Más trabajo de servidor, cero degradación en cliente.
- **Los dos**: capabilities para elegir el dialecto, ventana para no
  romper dentro de él.

La decisión pendiente real no es «¿SDUI sí/no?» sino «¿el IR adopta
evolución aditiva con negociación, o el rechazo estricto queda como
invariante de todos los boundaries?». Hasta que exista un consumidor,
PENDIENTES lo registra como riesgo, no como diseño.

## 4. Cómo podría funcionar (espacio de diseño, no decisión)

### 4.1 Lo que viaja

Candidato único honesto: **`IRDocument` JSON + envelope de contexto**.
El reconciler ya acepta `options.ir` directamente — una pantalla remota
sería: fetch del envelope → validar versión → inyectar signals/handlers
resueltos en cliente → `createReconciler` → el pipeline de DisplayOps →
host es idéntico al actual. Ningún backend nuevo, ninguna capa de
traducción.

Un envelope plausible (ilustrativo, no especificado):

```
{ "irVersion": 10, "sdui": 1,
  "doc": {…IRDocument…},
  "signals": {"s1": "Hola", "s2": 0},      // valores iniciales
  "actions": {"h1": "nav:/detalle/42"},     // intents declarativos
  "requires": {"nodes": ["text","button"], "events": ["press"]},
  "etag": "…", "ttl": 300 }
```

### 4.2 Los handlers — el punto delicado

El servidor no puede mandar comportamiento arbitrario; el cliente debe
conservar la autoridad. Dos familias:

- **Acciones registradas en la app**: el documento dice
  `handler: "agregar-carrito"`; la app resolvió ese nombre al instalar el
  host de pantallas remotas. Equivalente a `UIResult.handlers` pero con
  registry de la app en vez del template. Máxima libertad, cero código
  remoto.
- **Vocabulario de intents declarativo** (cerrado, como `shortcut`):
  `nav:/ruta`, `module:cart.add {…}`, `set:s2=v`, `emit:nombre`. El
  cliente interpreta; el servidor nunca ejecuta. Predecible y auditable —
  encaja con la filosofía de vocabulario cerrado del framework.

Ambas coexisten sin conflicto: intents para lo común, registry para lo
específico de la app.

### 4.3 Actualizaciones sin re-enviar el árbol

- Documento nuevo completo (refresh de pantalla).
- **Patch de signals**: `{signals:{s2:42}}` → escritura en las signals
  nombradas → re-render reactivo. Es el diff más barato posible y ya es
  nativo del modelo.
- Patch estructural (sub-árboles) — posible pero más complejo; la
  convención natural sería por `IRNode.id` (que existe para esto).

### 4.4 Integración con lo existente

- **Router**: una pantalla remota es una entry más (`nav:` la abre,
  NavState la restaura si el envelope cachea — NavState ya es
  serializable versionado).
- **Listas nativas**: `list.renderItem` remoto funcionaría porque el IR
  admite template estático (`IRNode`) directamente — las factories por id
  seguirían siendo locales.
- **Offline/caché**: `kv`/state ya existe; un envelope cacheado con etag
  + NavState da restore offline declarado.
- **Seguridad**: frontera de confianza real — firma/integridad del
  documento, allowlist de intents, y jamás `eval` (ADRs ya prohiben la
  serialización de funciones por eso mismo).

## 5. Descartado de antemano

- **DisplayOps directos por el wire**: expondría ids internos del display
  list, saltaría la validación del IR y obligaría al servidor a mantener
  estado del reconciler del cliente. Frágil y rompe capas — el servidor
  habla IR, no ops.
- **Código JS remoto (code push)**: inseguro, contra las políticas de
  store, y prohibido por diseño (ADR-0037 descartó `fn.toString()`+eval;
  los engines embebidos ni siquiera garantizan `eval`).

## 6. Estado y siguiente paso

- Pensado y preparado: IR serializable (hecho), handlers por nombre
  (hecho), descubrimiento de capacidades (hecho), ventana de versiones
  (patrón existente en snapshots).
- Decisión abierta: política de compatibilidad aditiva vs rechazo
  estricto en el boundary servidor→cliente (§7.5, PENDIENTES §11).
- Bloqueo honesto: ningún consumidor. El día que una app lo necesite, el
  spike mínimo es: envelope + registry de acciones + una pantalla remota
  en `examples/` — el resto del pipeline ya corre.

## Referencias

- ADR-0037 — IR serializable: factories por id (el origen del diseño)
- ADR-0151 — ventana de versiones `[MIN, CURRENT]` en snapshots/nav
- §7.5 del documento maestro — política de compatibilidad estricta
- `src/ir/schema.ts` — `IRDocument`/`IRNode`/`EventBinding`/`Binding`
- `src/ir/ui.ts` — `UIResult` (separación documento/handlers/factories)
- `docs/PENDIENTES.md` §11 — el item abierto que gobierna esta decisión
