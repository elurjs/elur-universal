# ADR-0183: Hermes — ES6BlockScoping en el runtime del bridge (source eval correcto)

Fecha: 2026-10-14 · Estado: aceptado

## Contexto

El carril de paridad Android descubrió una divergencia visual severa en el
path **dev** de Hermes: `examples/mareas` evaluado como **source** JS
(`--es appAsset <bundle>.js`) montaba el árbol completo — mismas views,
bounds y textos que bajo QuickJS, verificado por uiautomator — pero la
pantalla renderizaba **en blanco**.

Aislamiento por niveles (medido en emulador API 35, 2026-10-14):

- Eval del bundle: OK en ambos motores (~85 ms, `ir=10 dlAbi=11`).
- Ops emitidas: idénticas (frame 2 = 704 ops, 33.305 bytes codificados).
- Jerarquía Android y contenido de texto: byte a byte iguales.
- Píxeles: QuickJS pinta `#EEF5F6` (1.99M px); Hermes-source no pinta nada
  visible.

Causa raíz: `createTheme` itera la paleta con `for (const k of
Object.keys(base))` y crea un `computed(() => modes[mode.value][key])` por
token (`src/style/theme.ts:126`). **Hermes trata `let`/`const` como `var`
salvo que el runtime lleve `ES6BlockScoping`** — limitación documentada
upstream (facebook/hermes issues #575, #707, #1550): los closures sobre
variable de loop capturan el **valor final**, no binding por iteración.
Resultado: todos los tokens de tema colapsan a la última clave de la
paleta (`#BDD3D9` para todo) → texto y fondo idénticos → jerarquía
perfecta pero invisible. En QuickJS la misma fuente es spec-correcta.

Repro mínima en `hermes` 1.0.0 (HBC 99) — mismo resultado con `hermesc -O0/-O`:

```js
var f = [];
for (let i = 0; i < 3; i++) f.push(() => i);
f.map(g => g()); // spec: 0,1,2 — hermes sin flag: 3,3,3
```

## Decisión

Activar `RuntimeConfig.ES6BlockScoping` al crear el runtime en
`elurBridgeHermes.cpp::init_runtime`:

```cpp
auto config = ::hermes::vm::RuntimeConfig().rebuild();
config.withES6BlockScoping(true);
g_runtime = facebook::hermes::makeHermesRuntime(config.build());
```

El flag es **de runtime**, no de build: `eval.cpp` lo propaga a
`compileFlags` cuando el runtime compila source; los `.hbc` ya traen sus
propios `compileFlags` en el header del módulo (`HBC.cpp`) y ejecutan con
la semántica con la que fueron compilados — el path de producción no
cambia de comportamiento.

### Alternativas descartadas

- **Esperar a Static Hermes**: upstream lo hará default, pero es otro
  runtime/ABI. El flag existe en la versión pinnada
  (`hermes-android@260318099.0.2`, HBC 99) y resuelve hoy.
- **Bajada ES5 obligatoria para assets dev Hermes**: funciona (verificado:
  `elurMareas.es5.js` renderiza pixel-igual que QuickJS), pero hace el
  flujo dev asimétrico — el mismo `generated/elurMareas.js` ya no serviría
  para ambos motores, y cualquier bundle moderno futuro volvería a
  diverger silenciosamente. Se conserva como observación: **la salida ES5
  es la que se compila a `.hbc`/`.qjsc`**; el flag solo iguala la
  semántica del carril source.
- **Reescribir `theme.ts`** sin closures de loop: arregla un síntoma;
  cualquier `for(const…of){closure}` futuro en `src/` o en app del usuario
  reintroduce el bug. El problema es del motor, no del código.

## Consecuencias

- `hermes-source` evalúa `let`/`const` con semántica ES6 real → el bundle
  dev moderno corre igual en QuickJS y Hermes.
- El corpus `test:semantics` mide semántica **post-lowering ES5**; esta
  divergencia era *pre-lowering* (fuente moderna sobre source-eval). Queda
  documentada aquí y en PENDIENTES; si apareciera una divergencia similar
  no cubierta por el flag, el carril es el mismo: probe mínimo + flag o
  fail-loud.
- Riesgo residual upstream: `ES6BlockScoping` se anuncia como
  experimental en Hermes 1.0.0. El impacto de activarlo queda acotado al
  path dev (source); producción consume `.hbc` compilado de ES5.
- Sin bump de ABI: no cambia IR, Display List ni contratos de módulos —
  es configuración de runtime del host.

## Verificación

Emulador `sdk_gphone64_x86_64` API 35, `com.elur.mareas.dev`:

- `elurMareas.js` (ES moderno) bajo `engine=hermes`: **renderiza completo**
  — histograma de píxeles igual al de QuickJS (`#EEF5F6` ~1.99M, cards
  blancas 331.163 px, `#1F6F8B` 141.639 px).
- `elurApp.hbc` bajo `engine=hermes`: sin regresión — `hbc-eval` 6-12 ms y
  elurStress renderiza igual que antes del flag.
- TCK crypto bajo `engine=hermes` (source): 4/4 fail-closed, sin cambios.
- Probe local: `hermes -Xes6-block-scoping /tmp/loops2.js` → `0,1,2`
  correcto en las 4 formas de loop (`for-in const`, `for-of const`,
  `for-let`, `entries` destructuring).
