# Elur Universal — Documento de Arquitectura v5.10

| Campo | Detalle |
| --- | --- |
| Proyecto | Elur Universal |
| Versión del documento | 5.10 — Especificación de arquitectura e implementación |
| Autor | Deiver Vasquez |
| Estado | Vigente — reemplaza a v5.9 (incluye sus erratas, §1.4) |
| Alcance | Móvil nativo (Android implementado; iOS especificado, spike vía CI macOS), Web (SPA/SSG/SSR con build autocontenido), Linux nativo (GTK4 — implementado, §19.4), Desktop (D1 Tauri / D2 nativo — futuro), Embedded (futuro), SDUI (futuro) |
| Fecha | 2026-10 |
| Repositorio | `framework/` — `@elurjs/universal` |
| Licencia del código | Apache-2.0 (ADR-0173 — `framework/LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md`) |
| Licencia de este documento | CC-BY-4.0 + OWFa 1.0 del titular para implementadores (ADR-0173 — `LICENSE-SPEC.md`, `OWFA-1.0-Elur-Universal.md`) |

## Estado de contratos (v5.10)

Versiones vigentes, tomadas de la fuente (`src/`). Todo cambio exige ADR + bump.

| Contrato | Constante | Versión | Fuente | Introducido por |
| --- | --- | --- | --- | --- |
<!-- docgen:contracts -->
| IR | `IR_VERSION` | 10 | `src/ir/schema.ts` | ADR-0127 (herencia de estilos de texto en el reconciler) |
| Display List ABI | `DL_ABI_VERSION` | 11 | `src/transport/format.ts` | ADR-0165 (`transition` custom lleva `str32` JSON con el descriptor declarativo) |
| Módulos nativos ABI | `NATIVE_ABI_VERSION` | 7 | `src/native/manifest.ts` | ADR-0113 (CESM `cas`/`wait`/`notify`/`buffer`/struct) |
| Estado de navegación | `NAV_STATE_VERSION` | 1 | `src/router/types.ts` | ADR-0012 |
| Snapshot de estado app | `STATE_SNAPSHOT_VERSION` | 1 | `src/app/state.ts` | Restauración de proceso |
| Envelope de eventos | `EVENT_CONTRACT_VERSION` | 5 | `src/events.ts` | ADR-0159 (`pointer`/`key` desktop) |
| Vocabulario semántico | `SEMANTICS_VERSION` | 3 | `src/ir/semantics.ts` | ADR-0152 (expanded/invalid/required/valueMin-Max-Now-Text/actions/mixed) |
| Bytecode Hermes | `HBC` | 99 | hermesc pin `latest-v1`; runtime `hermes-android@260318099.0.2` | ADR-0016 |
| Bridge host ABI | `BRIDGE_ABI_VERSION` | 1 | `src/backends/native/index.ts` | ADR-0158 |
<!-- /docgen:contracts -->

## Convención de estado

Cada capacidad del documento lleva una etiqueta explícita:

- **Implementado** — código en el repo.
- **Verificado** — implementado y con evidencia de test o medición (fecha + entorno).
- **Implementado con límites** — funciona; los límites se declaran en el texto.
- **Diferido por decisión** — evaluado y pospuesto con trigger de reactivación.
- **Futuro** — no implementado; solo diseño.
- **Fuera de scope** — excluido deliberadamente del delivery actual.

La fuente de verdad viva es `docs/ESTADO.md`; la deuda declarada, `docs/PENDIENTES.md`; la consolidación de la implementación nativa, `docs/IMPLEMENTACION-NATIVA-v5.md`. Este documento es la especificación de arquitectura; los ADRs (`docs/adr/`) conservan la procedencia de cada decisión.

## Índice

**Parte I — Especificación**

1. Visión, alcance y principios
2. Modelo de arquitectura por planos
3. Modelo de aplicación: superficies, sesiones y lifecycle
4. Vocabulario universal: elementos, semántica, estilos y eventos
5. Reactividad, ownership y transacciones
6. Reconciliación, identidad y reciclaje
7. Protocolo de host: Display List, transporte, eventos y capacidades
8. Protocolos de interacción: listas, texto/IME, gestos y foco
9. Layout, texto y entorno adaptativo
10. Movimiento y transiciones: worklets y runners
11. Navegación, back predictivo y restauración
12. Motores JavaScript y runtime
13. Web: SPA/SSG/SSR, hidratación y SEO
14. Superficies nativas y extensiones: platform views, módulos nativos y CESM
15. Toolchain, build y distribución
16. Observabilidad y herramientas

**Parte II — Conformidad y evidencia**

17. Testing y TCK
18. Evidence ledger: tamaños y rendimiento medidos
19. Matriz de soporte y plataformas

**Parte III — Justificación**

20. Opciones descartadas
21. Comparativa
22. Riesgos y mitigaciones
23. Estado, deuda declarada y próximos pasos

**Apéndices**

- A. Glosario
- B. Referencias
- C. Registro de decisiones: lo que cada ADR dejó construido
- D. Especificación del IR
- E. Especificación del Display List
- F. Contrato de módulos nativos
- G. CrossEngineSharedMemory (CESM)
- H. Hallazgos que quedan como contrato
- I. ABI de host: superficie `ElurBridge`

---

# PARTE I — ESPECIFICACIÓN

## 1. Visión, alcance y principios

### 1.1 Tesis

Elur Universal es **una especificación de UI multiplataforma con hosts de referencia y un kit de conformidad** (hoy suite de regresión del contrato: ningún tercero ha implementado un host todavía — §17.2): un único árbol declarativo e inmutable (el IR), un solo reconciler, un solo protocolo de mutaciones (el Display List) y un conjunto de motores y hosts que materializan esa semántica en cada plataforma — vistas reales del SO en Android, DOM semántico en web, y los targets futuros iOS y desktop.

La afirmación que sostiene todo el proyecto: **«100 % nativo cuando quieras, un mismo código cuando puedas»**. No hay WebView en el camino móvil ni canvas en el camino web. La web recibe DOM semántico real con SSR e hidratación; el móvil recibe vistas del SO con Yoga, text input nativo, accesibilidad nativa y navegación nativa.

El desarrollador usa un framework — `ui`` templates, signals, `defineNativeModule`, `mountApp` — pero «ser Elur» se define por pasar el TCK del nivel que el host declara, no por coincidir con una implementación concreta. Esa distinción es lo que permite que el mismo contrato sirva a hosts que aún no existen (iOS, desktop) sin cambiar la semántica.

### 1.2 Principios normativos

Reemplazan a los principios de v4.1. Cada uno tiene una consecuencia exigible.

| # | Principio | Consecuencia normativa |
| --- | --- | --- |
| P1 | **Una semántica, muchos hosts.** | Un host es Elur si pasa el nivel TCK que declara; la matriz host × motor × SO × nivel se publica. |
| P2 | **Equivalencia antes que optimización.** | Ningún modo del dial de render ni fast path pierde bindings, eventos ni semántica; `auto` elige un camino equivalente. |
| P3 | **Soberanía del host en latencia.** | Scroll, gestos, animaciones, edición de texto, back y primer frame se ejecutan en el host a partir de descriptores; JS decide, no conduce frame a frame. |
| P4 | **Todo es dato.** | IR, ops, semántica, animaciones, navegación, capacidades, sesiones y estados son serializables, versionados y validables. |
| P5 | **Capacidades negociadas.** | La app declara módulos y capabilities requeridas/opcionales; el host publica las soportadas; la incompatibilidad es error de build o de arranque, nunca degradación silenciosa. |
| P6 | **Estándares primero.** | Semántica y estilos como subconjuntos estrictos de W3C/WHATWG (roles ARIA, Input Events, CSS Flexbox); motores según ECMA-262; mensajes i18n con MessageFormat 2. |
| P7 | **Ownership explícito.** | Todo recurso y trabajo asíncrono pertenece a un scope; disponerlo cancela y libera. |
| P8 | **Evidencia verificable.** | Cada cifra vive en el evidence ledger con commit, artefacto, entorno y datos crudos; el documento cita, no promete. |

Se conservan de v4.1 como principios fundacionales: honestidad técnica (toda cifra declara su fecha y entorno); texto y accesibilidad no opcionales (exigidos por el TCK T4); núcleo libre de DOM y de APIs nativas (todo `src/` corre en QuickJS-ng, Hermes y V8 sin modificación).

### 1.3 Qué no es Elur Universal

- No es un renderer de canvas universal: la web usa DOM, el móvil usa vistas del SO; el renderer propio (Skia) es opt-in por componente.
- No es una WebView wrapper: no hay WebView en producción móvil.
- No es un superset de React Native: no comparte su runtime, su bridge ni su modelo de módulos; el parecido es deliberado solo en la ergonomía de consumo de paquetes.
- No promete «un solo motor»: Hermes produce el bytecode de producción móvil, QuickJS-ng sirve dev, worklets de UI y desktop, V8 sirve web y tooling.

### 1.4 Estado del proyecto (v5.10)

- **Android**: target completo y verificado en dispositivo físico y emulador (módulos, navegación, IME, TalkBack, restauración de estado, energía, 16 KB, AAB firmable, paridad geométrica con la web).
- **Web**: backend DOM con SPA/SSG/SSR, hidratación sin re-render, streaming SSR, SSG universal con `generateStaticParams`, build SSR autocontenido (`--ssr`) y semántica aria implementada en Elur Kit.
- **App de referencia**: `examples/mareas` — misma base de código en web SSR y Android sin parches por plataforma; paridad geométrica **168/168 nodos, 0 divergentes** sobre una app y reloj fijado con tolerancias por clase de nodo (§17.4), extendida a **matriz multi-eje** por `visual-parity --matrix` — viewports 320/390/768 + dark + RTL + fontScale (carriles Android-only) × 3 pantallas, con goldens por carril, diff perceptual opcional y **carriles Android verificados en emulador API 35** (rtl converge 0 divergentes en home tras cablear la dirección ambiente a Yoga — ADR-0154/0155); y **90.7 % de líneas compartidas** medidas por `cli/measure-shared.mjs` con **0 líneas de Kotlin propio** del dev (§17, §18.1).
- **Backend nativo compartido**: `src/backends/native/` (renombrado de `backends/android` — no contenía nada Android-específico) + `mount.native.ts` sirven a todo host embebido por el resolver `.<plat> → .native` (ADR-0101); la divergencia entra por métodos opcionales de `ElurBridge` o por archivo `X.<plat>.ts` (§19.4).
- **ABI de host explícita (nuevo en v5.7)**: `BRIDGE_ABI_VERSION = 1` — la superficie `ElurBridge` (~15 métodos + canal `__elur_*`) queda versionada y reportada en el runtime (`bridgeAbi=N` junto a `ir`/`dlAbi`/`nav`), con contrato de hilos normativo: un hilo JS dueño, apply en el hilo UI del host, medida collect→drain, `uiWorklet` como única excepción declarada, eventos serializados, `callCommand` nunca bloqueante, y el host declarando `platform` (patrón `engine`, ADR-0041). ADR-0158.
- **Entrada desktop decidida (nuevo en v5.7)**: `pointer`, `contextmenu` y `key` entran al vocabulario de eventos — un solo ADR + bump `EVENT_CONTRACT 3 → 4` que aterriza con el primer aplicador desktop (Linux), para no romper el parse fail-closed de envelopes antes de tener emisor. Políticas declaradas: scrollbars = cromo del host, cursor = heurística, texto no seleccionable (exclusión), Alt+← = `__elur_back`, una ventana, Tab = orden de documento, `window{}` aditiva en `elur.app.json`. ADR-0159.
- **Linux nativo (nuevo en v5.8)**: segundo host nativo **implementado** — `targets/linux` (GTK4 + Pango + QuickJS-ng in-process, un solo hilo). Reutiliza intacto `src/backends/native/` (cero archivos `X.linux.ts` en la mitad JS) y cubre aplicador GtkFixed+Yoga, medida Pango, vocabulario de eventos completo (`pointer`/`key`/`hover`/IME/`select`), módulos `state`/`kv`/`location`/`i18n` + ImageService, transiciones nav system+declarativas+swipe-back, `spans`/`stateStyle`/`animate`/transforms, `update-semantics`→AT-SPI y clip redondeado (ADR-0160…0171, §19.4). Falsifica la pregunta «¿el `ElurBridge` es Android disfrazado?» — la ABI ADR-0158 quedó ejercida por dos hosts reales. Pendiente declarado: `semantics.actions` (sin API GTK4 de acciones por instancia), `enterkey` (sin hint de acción IME), `shell` (cromo móvil sin equivalente desktop), platform views, `uiWorklet`, delegado `layout`, scrollbars (cromo de plataforma aceptado) y `flushBinary` (bajo valor — `flushOps` mismo-contexto ya evita serialización).
- **Conformidad de terceros (nuevo en v5.9)**: la superficie de host pasa a ser un dato normativo — `src/backends/native/hostAbi.ts` genera el Apéndice I (métodos JS→host, canales host→JS, globals y obligaciones) y un test la ata a la interfaz real y a los canales que despachan Android y Linux. El host declara `ElurBridge.bridgeAbi` (≠ bundle → la sesión no arranca). El TCK certifica al host además de la sesión: identidad, frame real, timers y ack en el carril de sesión; eco de strings hostiles y cero payloads inválidos en el de módulos; `run-tck --host` corre cualquier host con gate de versiones y emite un reporte JSON. La primera corrida destapó tres fallos reales del host Linux (JSON con controles sin escapar, parser sin pares surrogate, commits nunca confirmados), ya corregidos. El estándar sigue abierto: hace falta un tercero, el repo público y la gobernanza (ADR-0172, §17.2).
- **Licencias (nuevo en v5.9)**: código bajo **Apache-2.0** (`LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md` con los textos MIT de Yoga/Hermes/QuickJS-NG, 0BSD de idiomorph, BSD-3 de Skia y la lista Apache-2.0 de Android); este documento bajo **CC-BY-4.0** más el **OWFa 1.0** del titular — cesión de copyright y non-assert de patentes para quien implemente un host desde la spec, sin tocar el código (`LICENSE-SPEC.md`, `OWFA-1.0-Elur-Universal.md`); política de marca en `TRADEMARKS.md` («compatible con Elur» exige reporte `run-tck` en verde); contribuciones con DCO 1.1 (`CONTRIBUTING.md`). El build copia la licencia de cada fuente declarada junto a los `.ttf` en cada artefacto. El OWFa está suscrito por el titular (`/s/` + fecha); pendiente la publicación del repo (ADR-0173, §23.4).
- **Erratas de v5.8**: Apéndice E.1 publicó los códigos de `transition` invertidos — el wire es `0=system, 1=none, 2=custom`; la fila de ADR-0170 hablaba de un «módulo image» (es el ImageService del host); la matriz §19.1 daba a Linux «T1–T5» sin distinguir objetivo de cobertura; §17.1 presentaba el 29/29 de sesión en Linux como evidencia del host cuando ese carril pasa sin host. Corregido aquí; las tablas de contrato del Apéndice E.2 e I ya no se escriben a mano.
- **Erratas de v5.9**: «DL ABI 10» quedó en prosa vigente (§2.1, §21.x) pese a ADR-0153 — el guard solo vigilaba el nombre completo de la constante, no los alias («DL ABI», «IR», «HBC»…), y un `docgen:skip` de línea abría por bug un bloque que silenciaba el resto del archivo. §17.4 citaba además un conteo unitario distinto del de §17.1 con la misma fecha. Corregido: los números normativos en tablas y prosa vigente son bloques `docgen` inline generados desde `src/`, y las referencias históricas llevan `docgen:skip` explícito.
- **Validación nativa real (nuevo en v5.10)**: TCK completo en Xiaomi charoite físico con ABI 11 — sesión **35/35** (incl. checks ADR-0172 por el bridge real: `platform`, `bridgeAbi`, `setTimer`, ack de frame) y módulos **18/18**; la primera corrida certificó un `.apk` residual de hace 10 días (paquete `*.universal.dev` vs `*.mareas.dev` instalado) — el estándar cazó el falso positivo y `tck-android` ahora exige `--config`. Linux gana harness T6 real (`tck-platform-linux.mjs`: AT-SPI + XTest + capturas, sin Xvfb en sesión local): **29/29** con `dir`→`gtk_widget_set_direction`+justify, `as` h1–h6→rol `heading` AT-SPI, NavState persistente verificado por SIGKILL+relaunch (`$XDG_STATE_HOME/elur/<appId>/navstate.json`, tmp+rename atómico) y scroll por wheel inyectado — que destapó un bug real: `snprintf("%.4f")` bajo `es_ES` emitía comas decimales → JSON inválido → `scrollFeed` congelado (fix `g_ascii_dtostr`, ADR-0176). AppImage con loaders gdk-pixbuf regenerados + `.desktop` validado (ADR-0177).
- **Layout y easings normativos (nuevo en v5.10)**: el mapeo estilo→Yoga vive una sola vez en `native/layout/` — Android, Linux y el oráculo comparten la misma tabla (antes triplicada con divergencias ocultas: `flex`/`gap`/`flexGrow` ignorados por los hosts, `alignSelf` distinto en el oráculo); corpus 31/31, cero drift (ADR-0174). Los easings con nombre son normativos: cubic-bezier CSS exacta resuelta por solver en JS (DOM-free), `PathInterpolator` en Android y `bezierY` en Linux — misma curva en los tres, verificada en paridad qjs/Hermes (ADR-0175).
- **Permisos y licencias en artefacto (nuevo en v5.10)**: `gen-host-integration --check` es gate de drift — `elur plugin add` no puede dejar el manifest/registrar desincronizados en CI. `THIRD_PARTY_NOTICES.md` viaja como asset del APK con pantalla nativa `ElurLicensesActivity` y deep link reservado `_licenses`.
- **Transiciones nav declarativas (nuevo en v5.8)**: `registerTransition` + descriptor `TransitionDef` DOM-free resuelto a datos en `TransitionSpec` — web los anima por WAAPI, Android por `ViewPropertyAnimator` y Linux por frame-clock; el `def` viaja por el carril binario como `str32` JSON → **DL_ABI_VERSION 10 → 11** (ADR-0165).
- **iOS**: especificado (ADR-0010 define la superficie Obj-C++/Swift); spike planificado vía CI macOS (`macos-15`, simulador) — sin hardware propio; va después de Linux.
- **Desktop**: D1 (Tauri + backend DOM) es el siguiente target confirmado; D2 (QuickJS-ng + Skia + vistas del SO) es futuro.
- **Motores**: QuickJS-ng 0.17.0 (pin vendored `60984dc`, BC 28 — ADR-0156) y Hermes (pin `hermes-android@260318099.0.2`, HBC 99) con paridad completa (<!-- docgen:parity-runs -->84/84<!-- /docgen:parity-runs --> lanes).

## 2. Modelo de arquitectura por planos

### 2.1 Los planos

La arquitectura de v4.1 presentaba «9 capas»; en v5 se re-describen como **planos con dueño explícito** — la numeración se conserva como referencia, pero el contrato es la frontera, no la capa.

```mermaid
block
    columns 1
    APP["Aplicación Elur — composition root"]
    C8["Capa 8 · SDUI (futuro)"]
    C7["Capa 7 · Tooling — CLI · codegen · release · TCK"]
    C6["Capa 6 · Animaciones — worklets · runners"]
    C5["Capa 5 · Layout — Yoga 3.2.1 · perfil L1"]
    C4["Capa 4 · Backends — DOM web · Views+Yoga Android"]
    C3["Capa 3 · Bridge — reconciler · DL ABI 11 · módulos ABI 7 · CESM"]
    C2["Capa 2 · Motor JS — Hermes HBC 99 · QuickJS-ng · V8"]
    C1["Capa 1 · Runtime — signals · effect · batch"]
    C0["Capa 0 · IR — serializable · versionado · IR 10"]

    classDef impl fill:#d5e8d4,stroke:#4d7a4d,color:#1a1a1a
    classDef partial fill:#fff2cc,stroke:#b09500,color:#1a1a1a
    classDef future fill:#f5f5f5,stroke:#999,color:#666
    classDef app fill:#dae8fc,stroke:#6c8ebf,color:#1a1a1a
    class C0,C1,C2,C3,C4,C5 impl
    class C6,C7 partial
    class C8 future
    class APP app
```

*Verde: implementado y verificado. Amarillo: implementado con límites declarados. Gris: futuro. Azul: punto de entrada de la app.*

| Capa | Nombre | Dueño del contrato | Estado |
| --- | --- | --- | --- |
| 0 | Vocabulario IR | `src/ir/schema.ts`, `src/ir/ui.ts`, `src/ir/semantics.ts` | Implementado (IR <!-- docgen:ir -->10<!-- /docgen:ir -->) |
| 1 | Runtime reactivo | `src/signals` (signals/computed/effect/batch) | Implementado, paridad verificada |
| 2 | Motor JS | adapters QuickJS-ng/Hermes, lowering ES5, HBC <!-- docgen:hbc -->99<!-- /docgen:hbc --> | Implementado, paridad <!-- docgen:parity-runs -->84/84<!-- /docgen:parity-runs --> |
| 3 | Bridge | `src/reconciler/`, `src/transport/`, `src/events.ts`, `src/native/` | Implementado (DL ABI <!-- docgen:dl-abi -->11<!-- /docgen:dl-abi -->) |
| 4 | Backends | `src/backends/web`, `src/backends/native` + `targets/<p>` (android implementado) | Implementado (web, Android) |
| 5 | Layout | Yoga 3.2.1 vendored, `native/layout-oracle/`, corpus L1 + oráculo Chromium | Implementado, corpus 31/31 |
| 6 | Animaciones | `src/animations/` (worklets, runners, gestures, compose) | Implementado con límites |
| 7 | Tooling | `cli/` (build, dev, doctor, create, plugin, engines, debug, gen-*) | Implementado con límites |
| 8 | SDUI | — | Futuro (diseño vigente) |

**Paquetes vs. capas** — la distribución física del ecosistema:

| Paquete | Rol | Contiene |
| --- | --- | --- |
| `@elurjs/universal` | El core de este documento (Capas 0–7) | IR, signals, reconciler, transporte, backends, router, módulos, toolchain |
| `@elurjs/kit` | **Framework de aplicación** (repo separado) — la capa de convenciones sobre universal | `scanRoutes`/`scanActions` (file-routes → tabla §11.1), semántica aria, superficie de acciones SSR, SSG, islands (diferido) |
| `@elurjs/{i18n,kv,location}` | Módulos de dominio del contrato §14 | Paquetes con `src/` DOM-free + bindings por plataforma + `elur.plugin.json` |

La frontera es deliberada: `universal` no conoce convenciones de app (una ruta es una `RouteRecord`, no un fichero); `kit` traduce ficheros y convenciones al contrato universal en build-time — un consumidor puede escribir su propio kit sin tocar el core.

### 2.2 Reglas de dependencia

1. Las dependencias son **estrictamente descendentes**: cada capa consume solo capas inferiores. El runtime (Capa 1) no conoce el IR; el reconciler (Capa 3) consume Capas 0 y 1.
2. **DOM-free obligatorio** en `ir/`, `reconciler/`, `router/`, `transport/`, `native/`, `animations/`, `app/`, `signals`: todo este código corre en QuickJS-ng, Hermes y V8 sin modificación. Los tests de paridad lo verifican por construcción.
3. **Los backends son aplicadores puros**: reciben ops, no toman decisiones de estructura. Toda decisión de reconciliación vive en el reconciler único.
4. **APIs prohibidas en código embebido**: `TextEncoder`, `TextDecoder`, `SharedArrayBuffer`, class fields, class expressions anónimas, literales BigInt — ausentes o inseguros en los motores embebidos. Semánticas que el lowering ES5 elimina uniformemente (medido por `test:semantics`, corpus de 45 probes): TDZ no lanza y BigInt no existe; el código embebido no puede depender de la TDZ fallando.
5. **Contratos versionados**: todo cambio de contrato (IR, Display List ABI, vocabulario de eventos, NavState, manifiesto de módulos, semántica) requiere ADR nuevo en `docs/adr/` y bump de la constante correspondiente.

### 2.3 Flujo de compilación (build pipeline)

```mermaid
flowchart LR
    SRC["Fuente TS<br/>app + framework"] --> BUN["bun build<br/>ES module"]
    BUN --> ES5["Babel preset-env<br/>→ ES5"]
    ES5 --> HBC["hermesc<br/>→ HBC 99 (.hbc)"]
    ES5 --> QJS["QuickJS-ng<br/>source directo"]
    HBC --> BUILD["<b>elur build --target</b><br/>1 resolución plataforma (X.plat.ts · __ELUR_PLATFORM__)<br/>2 scan imports → elur.plugin.json<br/>3 ElurModuleRegistrar.kt + sourceSets + keep rules<br/>4 merge permisos → AndroidManifest<br/>5 assets JS + manifest (hashes + dlAbi)<br/>6 Gradle — AAB · splits ABI · R8 · 16 KB"]
    QJS --> BUILD
    BUILD --> OUT["APK · AAB<br/>dist web"]

    classDef impl fill:#d5e8d4,stroke:#4d7a4d,color:#1a1a1a
    classDef build fill:#dae8fc,stroke:#6c8ebf,color:#1a1a1a
    class SRC,BUN,ES5,HBC,QJS,OUT impl
    class BUILD build
```

Identidad de artefactos: el bundle ES5 y el HBC derivan del mismo source con el mismo `--expose`; el runtime Hermes exige match exacto de versión de bytecode (BCProvider) — `libhermesvm.so` y `hermesc` van pineados como par (`latest-v1` = Hermes 1.0.0 / HBC 99). Bump de la dependencia = cambio de ABI → ADR obligatorio.

## 3. Modelo de aplicación: superficies, sesiones y lifecycle

### 3.1 Composition root y mountApp — Implementado (ADR-0099/0101)

La app tiene **un solo composition root** (`examples/*/entry.ts` — o `src/main.ts` en apps consumidoras creadas con `elur create`):

```ts
import { mountApp } from "@elurjs/universal";

const app = mountApp(App, {
  services: {
    modules: {
      required: [LocationModule],   // negociación obligatoria — fail-loud
      optional: [],                 // opcionales → sentinel si faltan
    },
  },
});
```

`mountApp` es **resolución por plataforma en build** (ADR-0101): el resolver del CLI prefiere `mount.<plataforma>.ts` sobre `mount.ts` y `--target` inyecta `__ELUR_PLATFORM__`. La app nunca escribe `if (platform === "android")` para montar; la constante `Platform` existe solo para valores de presentación.

La superficie completa de `services` (`AppDefinition.services`, `src/app/types.ts`): `modules` (required/optional → §14.2), `loadData(entry)` (loader por entry en navegación SPA — R3.6), `importer(path)` (resolución lazy de páginas), `onError(err, entry)` (errores async de pantalla: loadData/importer/factory — sin handler cae a `console.error`), `onDelegate(entry)`, y `data`/`dataUrl` para precarga. `state` declara `save()/restore()` para el snapshot §3.3 (embedded).

### 3.2 Superficies y sesiones — Implementado

Una **sesión** es la vida de un bridge montado. El handshake del host (`MODULE_CTL` → `hello`, capa de módulos) devuelve:

```ts
type ModuleHello = {
  sessionId: number;        // identidad de sesión — todas las llamadas la llevan
  platform: string;         // "android" | "web" | ...
  moduleAbi?: number;       // ABI de módulos del host — mismatch = fail-loud
  capabilities?: string[];  // capabilities del host (p.ej. "elur.binary-codec")
  modules?: string[];       // módulos registrados en el host
};
```

- **`session_reset`** está implementado: cuando el host reinicia la sesión (recarga de dev, recuperación), las llamadas nativas pendientes se drenan correctamente y el estado se renegocia.
- **Epochs de generación**: el renderer usa generation tokens para que callbacks sobre surfaces destruidas sean no-op (validado en el harness GPU de Fase 0).
- **Teardown**: `unmount()` libera runners, listeners, regiones CESM y handles de módulos; `release-all` (ctl de cortesía) vacía el bookkeeping del host.

### 3.3 Estado de aplicación y restauración — Implementado (STATE_SNAPSHOT_VERSION 1)

`src/app/state.ts` define el snapshot versionado de estado: la app puede serializar su estado vivo (signals registrados) y restaurarlo tras muerte de proceso o recarga. En Android se integra con el lifecycle de Activity (`savedInstanceState` / restauración) — verificado en dispositivo con kill + restore. Desde v5.4 cada entry del stack puede llevar dos campos aditivos (sin bump de versión — los readers antiguos los ignoran): `scroll` — mapa {id de autoría del scrolleable → `y` lógica} que el tracker `__elur_sct` escribe en vida y que el remount consume emitiendo `scrollTop` por `update-props` (ADR-0148) — y `focus` — id de autoría del último nodo enfocado, escrito por el tracker `__elur_foc` y restaurado como `update-semantics {focused:true}` al remount y al re-attach en pop-back (ADR-0149).

**Política de migración (ADR-0151):** el reader acepta la ventana `[STATE_SNAPSHOT_MIN_VERSION, STATE_SNAPSHOT_VERSION]` — un snapshot fuera de ella (v más nueva: downgrade; v bajo el piso: formato ilegible; payload malformado) se descarta **con log** y el mount hace cold boot. Es el caso OTA: una actualización que mata el proceso entre el save y el restore ya no degrada en silencio. Regla de bumps: los campos aditivos no bumpan `v`; un bump marca ruptura y sube `MIN` a la última versión ilegible + 1. La misma ventana gobierna `NAV_STATE_VERSION` (payload `elur-nav-state` SSR→cliente). El payload propio de la app (`snapshot.app`, `entry.state`, valores `persisted()`) migra en la capa de la app — `state.restore()` y el callback `accept` de `persisted()` son el punto de decisión; lo que no se puede perder vive en kv, durable entre upgrades por diseño.

Estado: **implementado y verificado en device** (lifecycle restore en el TCK de plataforma).

### 3.4 Hot reload con preservación de estado — Implementado (ADR-0111)

`elur dev --target web|android` ejecuta watch → rebuild → push de assets al dispositivo/emulador, con eventos NDJSON (`dev.start`, `dev.build.start|end`, `dev.watch`) en modo `--json`. El rebuild lleva un `devSeq` creciente y el estado de signals se siembra en el relaunch — holder de proceso en Android, `sessionStorage` + gate de restore en `mountWebApp` en web. Verificado on-device: `getRestore has=true` tras relaunch. Con `--ssr`, `dev --target web` reconstruye y reinicia el server SSR generado (ADR-0141).

### 3.5 Contrato embebido: `mountEmbeddedApp` y el canal `__elur_*` — Implementado (ADR-0070/0134)

En hosts embebidos (Android; mismo modelo para iOS/desktop), `mount.<plataforma>.ts` resuelve a `mountEmbeddedApp` (`src/app/embedded.ts`): la app entrega su `AppDefinition`, el mount crea el `EmbeddedHost` sobre el bridge nativo, monta `ScreenHost` (modo routed) o el reconciler (modo documento) e instala los **handlers reservados** — el vocabulario cerrado por el que el host entrega eventos de plataforma a la app. Un nombre fuera de este vocabulario nunca es invocable (R3.4: el bundle embebido solo consulta estos nombres — el resto del host object no es API):

| Handler | Payload | Entrega |
| --- | --- | --- |
| `__elur_back` | — | Back del sistema → `router.back()` |
| `__elur_swipe_begin` / `__elur_swipe_commit` / `__elur_swipe_cancel` | — | Predictive/edge back: `popPreview` + commit o cancel del screen host |
| `__elur_deeplink` | url | Deep link → tabla de rutas |
| `__elur_tab:<id>` | — | Activación de tab del shell → `router.setTab` |
| `__elur_timer` | id | Disparo de timer embebido (`setTimer`/`clearTimer`, ADR-0134) |
| `__elur_suspend` / `__elur_resume` / `__elur_close` | — | Lifecycle del host: suspend pausa timers; close libera la sesión |
| `__elur_frame` | — | Callback de frame (Choreographer-equivalente); un disparo por `requestFrame` |
| `__elur_commit_ack` | frame | Ack del commit aplicado — alimenta `pendingAcks` (lag JS→UI) |
| `__elur_vscroll:<listId>` | offset | Scroll virtual de listas nativas host-side |
| `__elur_scheme` | `light`/`dark` | Cambio de `uiMode` del SO → `setSystemColorScheme` |
| `__elur_uiwk` | `{id,status,finals}` | Resultados de worklets del `UIThreadRunner` |
| `__elur_module_*` | — | Canal de módulos: `defs`, `ctl`, `event`, `handles`, `result`, `waiters` (§14) |

En sentido JS→host, la superficie simétrica es igualmente cerrada: `flush`/`flushBinary`/`flushOps` (commits por frame), `requestFrame`, `setTimer`/`clearTimer`, `openUrl`, `colorScheme`, `debugNow` — todo lo demás del host object queda fuera del contrato.

## 4. Vocabulario universal: elementos, semántica, estilos y eventos

La Capa 0 es el contrato de autoría: qué puede expresar un árbol Elur y qué no.

### 4.1 Reglas del IR

| # | Regla | Consecuencia |
| --- | --- | --- |
| 1 | El IR es serializable y versionado | Habilita SDUI futuro, snapshots de testing, depuración y record/replay. `IR_VERSION` = 10. |
| 2 | Los backends son agnósticos al origen del IR | El mismo IR puede venir del template `ui`` `, de SDUI o de un test; el backend no distingue. |
| 3 | Mapeo semántico web | `as="h1\|p\|nav\|main\|…"` produce HTML semántico real; en nativo alimenta accesibilidad. |
| 4 | Marcadores de hidratación | `data-elur` en cada nodo emitido por SSR permite hidratación exacta sin re-render. |
| 5 | Perfil de layout L1 en modo portable | El contrato portable no es «lo que Yoga soporte» sino el **perfil L1** verificado contra el oráculo nativo (§9). |
| 6 | Comportamiento declarativo | `overflow: "scroll"` y comportamientos estructurales son datos del IR; la auto-detección está prohibida (medido: −43 % jank vs. detección imperativa). |
| 7 | Identidad estable | Todo nodo se identifica por posición estructural o `key` explícita; los IDs numéricos del wire se asignan en orden determinista del render pass. |
| 8 | Semántica explícita | Rol, nombre, estado y acciones se declaran (`SEMANTIC_PROPS`) o derivan por tabla normativa, nunca se infieren en el host. |
| 9 | Estado editable con dueño | Texto, selección, scroll y checked pertenecen al host; las escrituras JS conflictivas se difieren durante composición IME (protocolo §8.2). |
| 10 | Requisitos declarados | Módulos y componentes declaran capabilities, permisos y plataformas; la negociación ocurre en build o en mount (fail-loud), nunca en runtime silencioso. |

### 4.2 Elementos del vocabulario — Implementado

Tipos de nodo universales (nunca tipos nativos): `column`, `row`, `text`, `button`, `image`, `text-input`, `scroll-view`, `slider`, `switch`, `platform-view`, `list`, `screen`, `shell`… El conjunto exacto vive en `src/ir/schema.ts` y crece solo por ADR + bump de `IR_VERSION`.

Props universales: `as`, `key`, accesibilidad (`SEMANTIC_PROPS`), estilo `strict-flexbox` (perfil L1: `flexDirection`, `gap`, `padding`, `margin`, `alignItems`, `justifyContent`, `flexGrow/Shrink/Basis`, `width/height`, `min/max`, `aspectRatio`, `position:absolute`), color/tipografía portable.

Materialización por backend (generada de `ELEMENT_CATALOG`, `src/ir/catalog.ts` — el tipo `IRNodeType` exige una fila por elemento):

<!-- docgen:elements -->
| Elemento IR | Web | Android | Linux (GTK4) |
| --- | --- | --- | --- |
| `column` | `<div>` flex | `FrameLayout` posicionado por Yoga | `GtkFixed` posicionado por Yoga |
| `row` | `<div>` flex | `FrameLayout` posicionado por Yoga | `GtkFixed` posicionado por Yoga |
| `text` | `<span>` (o `as` semántico) | `TextView` | `GtkLabel` (wrap word-char) |
| `button` | `<button>` | `Button` (insets de tema anulados — Yoga manda) | `GtkButton` (hijos absorbidos como label) |
| `image` | `<img>` | `ImageView` + Coil 3 | `GtkPicture` + ImageService libsoup (ADR-0170) |
| `text-input` | `<input>` tipado por `keyboard` | `ElurEditText` (protocolo IME §8.2) | `GtkEntry` + `GtkIMContext` paralelo (ADR-0109) |
| `switch` | `<input type=checkbox>` | `Switch` | `GtkSwitch` |
| `slider` | `<input type=range>` | `SeekBar` | `GtkScale` |
| `scroll-view` | `<div>` overflow | `ElurScrollView` | `GtkScrolledWindow` + `GtkFixed` interno |
| `list` | `<div>` marcador `data-elur-type` | `ElurListView` → `RecyclerView` (§8.1) | `GtkFixed` — ventana JS (sin cap `native-list`) |
| `platform-view` | vista del módulo registrada | vista del módulo registrada | — (sin platform views, ADR-0177) |
| `canvas` | `<canvas>` 2D | `ElurCanvasView` (draw-list; Skia opt-in) | — (sin superficie canvas, ADR-0177) |
| `shell` | estructural (`<div>`) | estructural (`FrameLayout`) | `ElurClip` + `GtkFixed` interno (viewport de pantallas + swipe-back) |
<!-- /docgen:elements -->

**Cobertura de props por backend** (`PROPS_CAPABILITY`, fuente normativa en `schema.ts`, una columna por backend de `CAPABILITY_PLATFORMS`). Exact en todos los backends: <!-- docgen:props-exact -->`placeholder`, `value`, `checked`, `src`, `keyboard`, `selection`, `accessible`, `role`, `live`, `selected`, `disabled`, `hint`, `focused`, `focusable`, `expanded`, `invalid`, `valueMin`, `valueMax`, `valueNow`, `dir`, `spans`, `scrollTop`, `shortcut`<!-- /docgen:props-exact -->. Las entradas con algún backend no-exacto — divergencias declaradas, no silenciosas:

<!-- docgen:props-matrix -->
| Prop | Web | Android | Linux (GTK4) | Nota |
| --- | --- | --- | --- | --- |
| `min` | approx | exact | exact | web: propiedad DOM genérica (input range) |
| `max` | approx | exact | exact | web: propiedad DOM genérica (input range) |
| `url` | **no** | exact | **no** | web: `el.url = v` no navega un iframe — falta mapeo a src; linux: sin WebView en el host GTK4 |
| `draw` | exact | exact | **no** | linux: sin superficie `canvas` en el host GTK4 (pendiente declarado, ADR-0177) |
| `renderPolicy` | approx | exact | approx | solo `canvas`; web y linux: única superficie (la ignoran) |
| `autocomplete` | exact | exact | approx | linux: GTK4 no tiene framework de autofill — el token se acepta sin efecto |
| `enterkey` | exact | exact | approx | linux: sin teclado virtual con tecla de acción — Enter dispara `submit` (ADR-0179) |
| `maxlength` | exact | exact | approx | linux: gtk_entry_set_max_length cuenta code points; web/android unidades UTF-16 — difieren fuera del BMP |
| `label` | exact | exact | approx | linux: en `text` el accessible-name de GtkLabel es su propio texto (GTK4 no deja sobrescribirlo); resto de tipos exact |
| `required` | exact | approx | exact | android: sin flag nativo → stateDescription localizada; web: aria-required + attr required; linux: GTK_ACCESSIBLE_PROPERTY_REQUIRED |
| `valueText` | exact | approx | exact | android: stateDescription (sin campo de value-text nativo); linux: GTK_ACCESSIBLE_PROPERTY_VALUE_TEXT |
| `actions` | **no** | exact | **no** | web: sin API DOM de acciones SR — CustomEvent programático sí despacha; linux: GtkAccessible sin acciones por instancia (ADR-0177) |
| `href` | exact | approx | approx | ADR-0133: interna → router.push (sin @press), externa → ElurBridge.openUrl (linux: GtkUriLauncher); web: enlace real con as="a" |
| `as` | exact | approx | approx | android/linux: solo h1..h6 → heading de accesibilidad |
| `shell` | exact | exact | **no** | linux: la barra de tabs (BottomNavigationView) es cromo móvil sin equivalente desktop — la vía es chrome:"none" + barra propia (ADR-0177) |
| `animate` | exact | approx | approx | android: solo first→last keyframe; sin iterations ni fill; linux: subset de 6 props, easing por iteración (no por intervalo, ADR-0169) |
| `animate-exit` | approx | approx | approx | spec guardada y corrida al delete-node — subset WAAPI en todos |
| `stateStyle` | exact | approx | approx | android: hovered solo con puntero; corners de borde por lado no mitrados; linux: `selected` solo en widgets con selección propia (ADR-0168) |
| `activeTab` | approx | exact | **no** | shell tabs: android selecciona el item del BNV; web marca aria-current; linux: sin barra de tabs (ver `shell`) |
| `layoutParams` | approx | exact | approx | web y linux: recibida e ignorada explícitamente (sin delegados aún); android: objeto al delegado (masonry: columns/gap) |
| `sticky` | exact | exact | **no** | ADR-0150: web position:sticky+top; android translationY por tick de scroll en ElurScrollView con clamp al padre (containing block); linux: pendiente |
<!-- /docgen:props-matrix -->

`isPortableProp(key)`/`isPortableEvent(name)` derivan la portabilidad de estas mismas matrices — `approx` cuenta como portable porque la degradación está documentada en `note`. Desde v5.3 toda entrada `approx`/`no` lleva además ficha de divergencia `{class, adr}` (normativa | aproximación | bug aceptado) y el conteo por clase está presupuestado en CI — ADR-0146, §9.2.

### 4.3 Semántica de accesibilidad — Implementado (ADR-0108/0117/0152, SEMANTICS_VERSION 3)

La accesibilidad es **una op dedicada del Display List** (`update-semantics`, opcode 24), no props genéricas. El vocabulario es cerrado y versionado (v3, ADR-0152 — formularios reales: `checked` además acepta `"mixed"` → `aria-checked="mixed"`/`indeterminate` web, `checkable+unchecked`+stateDescription Android):

<!-- docgen:semantics-matrix -->
| Clave | Web | Android | Linux (GTK4) |
| --- | --- | --- | --- |
| `label` | img → alt; resto → aria-label | View.contentDescription | GTK_ACCESSIBLE_PROPERTY_LABEL (en `text`, GtkLabel usa su propio texto — aprox) |
| `accessible` | false → aria-hidden="true" | IMPORTANT_FOR_ACCESSIBILITY_NO / YES | false → accessible-role NONE (fuera del árbol AT); true restaura el rol |
| `role` | atributo role | AccessibilityNodeInfoCompat.roleDescription | accessible-role por instancia + ROLE_DESCRIPTION con el nombre ARIA |
| `live` | aria-live | View.accessibilityLiveRegion (1=polite, 2=assertive) | gtk_accessible_announce al cambiar el texto (polite/assertive) |
| `checked` | input → .checked (a11y nativa; "mixed" → indeterminate); resto → aria-checked | CompoundButton.isChecked + nodeInfo.checkable/checked; "mixed" → stateDescription | GtkSwitch.active + GTK_ACCESSIBLE_STATE_CHECKED ("mixed" → tristate nativo) |
| `selected` | aria-selected | View.isSelected | GTK_ACCESSIBLE_STATE_SELECTED |
| `disabled` | aria-disabled + atributo disabled en form elements | View.isEnabled = !v | gtk_widget_set_sensitive + GTK_ACCESSIBLE_STATE_DISABLED |
| `hint` | input/textarea → aria-placeholder; resto → aria-description | nodeInfo.hintText | GTK_ACCESSIBLE_PROPERTY_DESCRIPTION |
| `focused` | el.focus() / el.blur() | requestFocus() / clearFocus() | gtk_widget_grab_focus / gtk_root_set_focus(NULL) |
| `focusable` | tabindex=0 \| -1; null retira | View.isFocusable | gtk_widget_set_focusable; null → default del widget |
| `expanded` | aria-expanded | nodeInfo.addAction(ACTION_EXPAND\|ACTION_COLLAPSE) → evento `action` | GTK_ACCESSIBLE_STATE_EXPANDED |
| `invalid` | aria-invalid | nodeInfo.setContentInvalid(on) | GTK_ACCESSIBLE_STATE_INVALID (true/grammar/spelling) |
| `required` | aria-required + atributo required en input/textarea/select | nodeInfo.stateDescription (aprox — sin flag nativo) | GTK_ACCESSIBLE_PROPERTY_REQUIRED |
| `valueMin` | aria-valuemin | nodeInfo.rangeInfo.min (RangeInfoCompat — requiere min+max+now) | GTK_ACCESSIBLE_PROPERTY_VALUE_MIN |
| `valueMax` | aria-valuemax | nodeInfo.rangeInfo.max (RangeInfoCompat — requiere min+max+now) | GTK_ACCESSIBLE_PROPERTY_VALUE_MAX |
| `valueNow` | aria-valuenow | nodeInfo.rangeInfo.current (RangeInfoCompat — requiere min+max+now) | GTK_ACCESSIBLE_PROPERTY_VALUE_NOW |
| `valueText` | aria-valuetext | nodeInfo.stateDescription (aprox — TalkBack lo lee como estado) | GTK_ACCESSIBLE_PROPERTY_VALUE_TEXT |
| `actions` | sin equivalente DOM (evento `elur:action` sí enlaza) | nodeInfo.addAction(AccessibilityActionCompat) → performAccessibilityAction → `action` | sin equivalente — GtkAccessible no expone acciones por instancia (ADR-0177) |
<!-- /docgen:semantics-matrix -->

Cada entrada del wire es tipada (tag 3 = bool). Una clave sin mapeo en un backend es un agujero que el TCK T4 certifica — **28/28 en QuickJS y Hermes**. Verificado en dispositivo físico (2026-10-04): `ElurSemanticsTest` materializa label→contentDescription, role→roleDescription, live→accessibilityLiveRegion y checked/selected/disabled/hint/accessible=false en el nodeInfo real; TalkBack, font scale y touch targets ejercitados en el informe de plataforma.

**Deuda declarada**: focus traps (contención de foco en diálogos/overlays) quedan diferidos — la restauración declarativa de foco ya está implementada (ADR-0149, §3.3/§11.3); el vocabulario crece por bump de `SEMANTICS_VERSION`.

### 4.4 Eventos universales — Implementado (EVENT_CONTRACT_VERSION <!-- docgen:event-contract -->5<!-- /docgen:event-contract -->)

Vocabulario de intención (`@press`, `@input`, `@change`, `@scroll`, `@select`, `@focus`, `@blur`, `@composition`, `@action`, `@hover`, `@contextMenu`, `@pointer`, `@key`, `@longPress`, `@pan`, `@submit`, `@shortcut`), nunca eventos de plataforma. `@action` (ADR-0152) es la invocación de una acción a11y declarada — TalkBack `performAccessibilityAction` en Android (payload `{action:id}`; cae a `press` si no hay handler), CustomEvent `elur:action` programático en web. `@pointer`/`@key` (ADR-0159) cubren la entrada desktop — puntero enter/leave/move con `{phase,x,y}` y tecla física con `{key,ctrl?,alt?,shift?,meta?}`; `@contextMenu` gana payload de coordenadas. Todo evento llega al handler como **envelope uniforme** — la única forma que la app ve:

```ts
interface EventEnvelope<E extends EventName> {
  v: number;              // EVENT_CONTRACT_VERSION (= 4)
  event: E;               // nombre del vocabulario
  origin: "user" | "program";   // gesto real vs. escritura programática
  ts: number;             // reloj del host en ms — comparable entre eventos
  data: EventDataMap[E];  // payload tipado por evento
}
```

Payloads tipados (`EventDataMap`): `press {key?}`, `input {text, progress?, composing}`, `composition {phase: start|update|end, text}`, `change {checked}`, `scroll {y, vh, ty?, node?}`, `select {start,end}`, `focus`/`blur {}`, `pointer {phase, x, y}`, `key {key, ctrl?, alt?, shift?, meta?}`, `contextMenu {x, y}`.

**Clases de evento** (parte del ABI del módulo):

| Clase | Definición | Despacho |
| --- | --- | --- |
| `discrete` (default) | Ocurrencia puntual | Entrega garantizada por el bridge |
| `continuous` | Ráfaga ligada a gesto/scroll/sensor | Coalescido por frame: como mucho un evento continuo por tipo y por frame cruza la frontera |

Regla de ABI: cambiar `continuous ↔ discrete` exige bump de `abiVersion` del módulo.

**Origen honesto**: `origin: "program"` declara escrituras programáticas (SeekBar.fromUser=false); un `setText` suprimido durante composición no llega. Los backends rellenan el campo honestamente — el TCK lo verifica.

**Cobertura por backend** (`EVENTS_CAPABILITY` en `schema.ts`; la clase por defecto sale de `EVENT_DEFAULT_CLASS`) — el vocabulario completo con su estado real de despacho:

<!-- docgen:events-matrix -->
| Evento | Clase | Web | Android | Linux (GTK4) | Nota |
| --- | --- | --- | --- | --- | --- |
| `press` | discrete | exact | exact | exact | · |
| `longPress` | discrete | exact | exact | exact | ADR-0179: {x,y}; también en filas template de lista nativa (android) |
| `hover` | continuous | exact | exact | exact | ADR-0179: solo la entrada; android: OnHoverListener (mouse/lápiz) |
| `focus` | discrete | exact | exact | exact | · |
| `blur` | discrete | exact | exact | exact | · |
| `contextMenu` | discrete | exact | exact | exact | ADR-0159: payload {x,y}; android: context click (botón secundario/lápiz); linux: click secundario |
| `shortcut` | discrete | exact | exact | exact | ADR-0179: {combo}; android: Activity.dispatchKeyEvent (teclado físico); linux: key controller en captura sobre la ventana |
| `pan` | continuous | exact | exact | exact | ADR-0179: {phase,x,y,dx,dy}; un pan iniciado no produce press |
| `scroll` | continuous | exact | exact | exact | · |
| `input` | continuous | exact | exact | exact | · |
| `composition` | discrete | exact | exact | exact | ADR-0109: compositionstart/update/end ↔ transiciones del span SPAN_COMPOSING; linux: GtkIMContext propio en paralelo |
| `change` | discrete | exact | exact | exact | · |
| `select` | discrete | exact | exact | exact | · |
| `submit` | discrete | exact | exact | exact | ADR-0179: {text}; android: OnEditorActionListener; web: Enter en <input>; linux: GtkEntry::activate |
| `action` | discrete | exact | exact | **no** | linux: AT-SPI no expone acciones custom por instancia en GTK4 (ADR-0177) |
| `pointer` | continuous | exact | exact | exact | web: pointerenter/leave/move; android: hover enter/move/exit; linux: GtkEventControllerMotion → {phase,x,y} |
| `key` | discrete | exact | exact | exact | {key,ctrl,alt,shift,meta} en vocabulario KeyboardEvent.key; android/linux traducen keycode/keyval (ADR-0179) |
<!-- /docgen:events-matrix -->

### 4.5 Autoría de plantillas `ui`` — Implementado (ADR-0127/0128/0130/0131)

El tag `ui`` produce IR directamente — es el camino **zero-build**: sin JSX ni paso de compilación obligatorio. La sintaxis de autoría no casa con el IR (regla §4.1 #2: el backend no distingue el origen) — ya coexisten tres generadores (template `ui`` `, builders `column()/text()`, tests) y un **compilador JSX→IR es un lane opcional legítimo** (aportaría tooling de IDE, type-checking intra-plantilla y el pool React), diferido, no vetado: `ui`` ` queda como el camino sin build. Sobre la base `ui`` ` vive la ergonomía que la app de referencia ejercita sin parches por plataforma:

- **Expresiones reactivas** `${() => expr}` (ADR-0130): en posición de texto (`${() => "Hola " + user()}`), en props (`href=${() => "/p/" + id()}`), en estilo por clave (`opacity=${() => …}`) y como regiones dinámicas (`() => cond ? ui`…` : null` → subárbol que se (des)monta al cambiar). La expresión se suscribe a las signals leídas y emite ops solo de lo afectado.
- **Fragmentos disueltos** (ADR-0128): un `ui`` anidado inline no crea nodo contenedor — sus hijos se disuelven en el padre; `list` no virtual usa `display:contents` en web y bbox-de-hijas transparente en Android.
- **Herencia de estilos de texto** (ADR-0127, `IR_VERSION` 10): `fontSize`/`fontFamily`/`color`/`lineHeight` declarados en un contenedor se heredan a los `text` descendientes — el reconciler materializa el estilo efectivo; cada backend solo aplica claves atómicas.
- **`stateStyle`** (ADR-0131): estilos por estado declarados junto al estilo base — vocabulario `selected`/`hovered`/`focused`/`pressed`/`disabled` con **orden de prioridad contractual** de menor a mayor (CSS: último gana; `StateListDrawable` de Android invierte el orden — primero gana). Subconjunto de claves aplicables (`STATE_STYLE_KEYS`): color/fondo, bordes por edge, decoración tipográfica y transforms. Web usa el serializador compartido (`:active`/`:focus`/atributos); Android materializa con `ElurBoxDrawable` + state lists del SO.
- **Shorthands expandidos en el reconciler** (ADR-0127): `flex: N` → `flexGrow/flexShrink/flexBasis` — `StyleKey` conserva claves atómicas y el strict-mode no filtra el shorthand.

### 4.6 Escape hatches — Implementado

- `renderPolicy: "auto" | "custom" | "native"` por componente (§6.4).
- `Platform` constante inyectada por build para valores de presentación.
- `when(capability)` — condicionales por capability negociada, no por nombre de plataforma.
- Módulos nativos para todo lo que el vocabulario no cubre (§14).

### 4.7 El IR como target de generación — posicionamiento (diseño vigente)

La consecuencia estratégica de P4 («todo es dato»): un IR **serializable + versionado + validable por esquema** es un target natural para UI generada por máquina — por servidor (SDUI) o por modelos (UI agentiva). Ni JSX ni los widget-trees de Flutter ofrecen esa propiedad con la misma limpieza: ambos son sintaxis de autoría compilada a código, no un formato de datos con contrato.

**Sustento externo, verificable**:

- **A2UI (Google, nov-2025, Apache-2.0)**: protocolo abierto de «UI generada por agentes» con el **mismo diseño que el IR de Elur** — mensajes JSON declarativos (`createSurface`/`updateComponents`/`updateDataModel`), catálogo cerrado de componentes que el cliente anuncia y renderiza con sus widgets nativos, y la regla dura compartida: **la UI viaja como datos, nunca como código ejecutable** (frontera de confianza agente→renderer). La convergencia independiente valida el diseño: un IR versionado + vocabulario cerrado + renderers nativos es exactamente lo que A2UI necesita del lado cliente — Elur ya tiene las tres piezas.
- **SDUI en producción masiva**: Airbnb Ghost Platform (esquema compartido web/iOS/Android), Lyft (Server-Driven UI tras Server-Supplemented), Yelp CHAOS (8 clientes unificados), Airbnb Lona (spec de componentes **versionada** en JSON — el mismo patrón que `IR_VERSION`). La industria ya paga el coste de mantener estos formatos por empresa; Elur lo tiene como contrato de plataforma.
- **Lo que ya existe vs. lo que falta**: el IR, el vocabulario cerrado, la validación por versión y los renderers están implementados y certificados (TCK). Capa 8 (SDUI) queda como el transporte + gateway + política de caché encima — el renderer ya es el existente. Un lane `A2UI→IR` o `IR→catalog` sería un adaptador, no una arquitectura nueva.

No es promesa: es el gap entre «el renderer y el contrato existen» (verificado) y «el servidor/agente que emite IR» (Capa 8, futuro declarado).

### 4.8 Ejemplo: Counter (IR generado)

```ts
const count = signal(0);
const inc = () => { count.value = count.value + 1; };

const Counter = () => ui`
  <column gap={12} padding={16}>
    <text as="h1">Contador: ${count.value}</text>
    <button @press=${inc}>+</button>
  </column>
`;
```

El parser produce IR serializable con bindings inline (kind `signal`/`computed`/`template`), referencias de handlers por nombre, y props/estilo solo con lo declarado (nunca campos `undefined`). Spec completa en Apéndice D.
