# ADR-0172 — Conformidad de host por terceros: ABI normativa como dato, carriles TCK que certifican al host y reporte de conformidad

Estado: implementado (2026-10-12) — la parte técnica. El estándar
completo exige un tercero real y piezas fuera del repo (ver
«Pendiente»).

## Contexto

Revisión externa: *«El TCK no lo ha pasado ningún tercero. Una suite de
conformidad demuestra que la spec es implementable cuando alguien
distinto del autor escribe un host y la pasa. Hasta entonces es una
buena suite de regresión. Las exclusiones de scope (npm público,
gobernanza/RFC, firma, device farm) son justo lo que convierte una spec
abierta en algo real.»*

La auditoría contra ese estándar (2026-10-12) encontró que ni siquiera
la parte que depende solo del repo lo cumplía:

1. **El TCK de sesión no certificaba hosts.** Pasa 29/29 en qjs y
   hermes CLI *sin* `ElurBridge`; los eventos se inyectan llamando desde
   JS a los mismos globals que usaría el host. Sus comentarios afirmaban
   verificar «JNI modified-UTF8 → JS» y que la semántica «materializa
   on-device» — ninguno de los dos cruzaba el host.
2. **El TCK de módulos (el que sí certifica al host) corrió sobre un
   bundle viejo** sin que nada lo detectara: el «15/15 en Linux»
   reportado salió de `elurTckModules.js` del 2026-10-03 (IR 9 / DL ABI
   10). Y no ejercía strings hostiles: el host Linux emitía JSON
   inválido con controles sin escapar (`\t`, `\r`, U+0001), su parser
   ignoraba `\b`/`\f` y partía los pares surrogate escapados en CESU-8,
   y el eco truncaba en NUL embebido.
3. **Linux nunca confirmaba commits.** `flushOps` envolvía `{ops}` sin
   `frame` → `__elur_commit_ack` salía siempre con 0 → `ackSeen` nunca
   activo: backpressure y latencia send→ack muertos, `pendingAcks`
   creciendo como si el host estuviera bloqueado. Invisible sin un
   check de host.
4. **La spec no era autosuficiente.** El documento maestro no nombraba
   `__elurCallHandler`/`__elurCallHandlerWithString`,
   `__elur_module_result`/`__elur_module_event`, `cancelCommand`, los
   canales escalares heredados (`onScroll`, `onDensity`,
   `onViewportResize`) ni `__elur_tab:<id>`. La «spec normativa» de la
   superficie vivía en una propuesta (`targets-nativos-nuevos.md` §2).
   Escribir un host exigía leer el código de otro host.
5. **El fail-loud de `BRIDGE_ABI_VERSION` no existía.** Su JSDoc decía
   «el host la declara y el JS la reporta»; ningún host la declaraba —
   el JS reportaba su propia constante.
6. **Payloads inválidos de canales reservados se descartaban en
   silencio** (`__elur_module_result`, `__elur_module_event`,
   `__elur_uiwk`): un host roto colgaba promesas sin rastro.
7. **Procedencia y contratos stale en el código**: la identidad
   declarada de motor citaba ADR-0041 (diff con treap) en lugar de
   ADR-0044; el JSDoc de `TransitionSpec` seguía diciendo que el carril
   binario no lleva `def` (falso desde ABI 11); `layout` (op 17) figuraba
   como «reservada» cuando es interna del host. El documento v5.8
   publicó los códigos de `transition` invertidos (`0=none/1=system`;
   el wire es `System=0, None=1, Custom=2`) — una tabla escrita a mano.

## Decisión

1. **La ABI de host es un dato** — `src/backends/native/hostAbi.ts`:
   `HOST_CALLS` (JS→host: miembro, firma, capacidad, ADR, contrato),
   `HOST_CHANNELS` (host→JS: nombre, payload, cuándo, ADR),
   `JS_GLOBALS` y `HOST_OBLIGATIONS` (hilos, orden de eval, drenado de
   jobs, UTF-8/locale/RFC 8259, una respuesta por comando, cierre). El
   Apéndice I del documento maestro se genera de ahí (bloques docgen
   `host-abi-*`) y el Apéndice E.2 de `WIRE_OPS` (`wire-ops`) — ninguna
   tabla de contrato se vuelve a escribir a mano. Sustituye a la
   propuesta §2 como fuente normativa.
2. **Gate de deriva** (`tests/unit/test-host-abi.test.ts`): `HOST_CALLS`
   = miembros de `NativeBridge`; todo nombre `__elur_*` de `src/` y todo
   canal que despacha un host (Linux `.cpp`, Android `.kt`/`.cpp`) está
   tabulado; ninguna entrada muerta; cada entrada cita un ADR existente.
   Los handlers internos del reconciler (`__elur_sct:*`, `__elur_foc:*`,
   `__elur_vscroll:*`) viajan por el canal genérico de `attach-event`.
3. **`ElurBridge.bridgeAbi` declarado por el host**; ≠
   `BRIDGE_ABI_VERSION` → `createEmbeddedHost` lanza antes de registrar
   nada. Aditivo: sin bump (ausente = host previo a la declaración; el
   TCK lo exige). Android (QuickJS y Hermes) y Linux declaran 1; Android
   declara además `platform: "android"` (antes dependía del fallback).
   El runtime lo publica: `… caps=… hostBridgeAbi=N|none`.
4. **TCK que certifica al host**:
   - sesión: con `ElurBridge` presente añade el carril de host —
     identidad declarada (`engine`, `platform`, `bridgeAbi`), frame real
     (`requestFrame` → `__elur_frame`, sin `frame()` manual), timers
     (`setTimer` → `__elur_timer`) y ack (`__elur_commit_ack` confirma el
     último commit). En CLI no se emite (29 checks); en host son 35;
   - módulos: eco de un string hostil (astral, combinante, CJK, RTL, NUL,
     controles, comillas/backslash, U+2028/9) con deadline — un host que
     corrompe la reply da FAIL en vez de colgar — y «cero payloads JSON
     inválidos en canales reservados» (métrica nueva
     `hostProtocolErrors`; el descarte ahora loguea `console.error`).
5. **Runner de conformidad** (`cli/run-tck.mjs`): `--host "<cmd>"` con
   `{dir}`/`{name}` corre los carriles en cualquier host y lo cierra al
   ver `TCK-END`; regenera los bundles por defecto (`--no-gen` lo
   salta); compara la línea `[elur] runtime` con las constantes de
   `src/` (bundle de otro contrato = FAIL); `--report` escribe el
   reporte JSON (contrato vigente, runtime declarado, plataforma,
   checks por carril, commit, árbol sucio, fecha) — el artefacto de una
   declaración de conformidad. `bun run test:tck-linux` lo usa.
6. **Estándar declarado**: un TCK que solo pasan hosts del autor es
   suite de regresión del contrato. Conformidad = un tercero implementa
   un host desde el documento (Apéndices E, F, I) sin leer `targets/`,
   corre `run-tck --host` y publica su reporte. Hasta que ocurra, el
   documento no llama «certificado» a ningún host propio.

## Alternativas descartadas

- **Tablas de ABI escritas a mano en el documento**: es exactamente lo
  que publicó los códigos de `transition` invertidos en v5.8.
- **Bump a `BRIDGE_ABI_VERSION 2` por `bridgeAbi`**: la propiedad es
  aditiva — un host previo sigue funcionando; el bump marca ruptura.
- **Introspección del aplicador por un método nuevo del bridge**
  (`tckSnapshot`): el host se auto-reportaría el árbol que dice haber
  construido. Para el aplicador vale más un harness por SO que observe
  por las APIs de la plataforma (uiautomator, AT-SPI) más las trazas
  `[rect]` ya compartidas por Android y Linux.
- **Mantener `droppedAfterClose === 1`**: suponía el posteo asíncrono de
  Android; un host síncrono cuenta su propio trabajo tardío.

## Pendiente (el estándar no se cierra desde el repo)

Fuera del repo — decisiones del autor:

- **Un tercero real** que escriba un host desde el documento.
- **Licencia** — resuelta en ADR-0173 (código Apache-2.0; documento
  CC-BY-4.0 + OWFa 1.0; pendiente la firma del OWFa y la publicación),
  **repositorio público** (hoy privado) y la **fuente del documento
  bajo control de versiones** (`v5-src/` vive fuera de git).
- **Gobernanza**: proceso de RFC para cambios de contrato, política de
  versiones publicada y registro de reportes de conformidad.
- **Publicación** (npm `@elurjs/*` con provenance, AAR en Maven) y
  **firma**; **device farm** para el carril T6.

Técnico, dentro del repo:

- **Mapeo estilo→Yoga triplicado**: `elurYoga.cpp` (Android),
  `elur_yoga.cpp` (Linux) y el oráculo (`native/layout-oracle`) traducen
  las mismas 29 claves por separado — el oráculo valida su propia copia,
  no la de los hosts. Un tercero escribiría la cuarta. Subirlo a
  `native/layout` (como CESM) es el siguiente paso de mayor impacto.
- **Harness de plataforma Linux** (AT-SPI + captura bajo Xvfb) para el
  carril T6; hoy solo Android tiene `tck-platform.mjs`.
- **Android on-device** — cerrado 2026-10-13 (Xiaomi): sesión 35/35,
  módulos 18/18 vía `cli/tck-android.sh` (adb push + logcat). Primer
  intento certificó un APK residual — el paquete del build es
  `com.elur.mareas.dev`.
- **Curvas de easing con nombre**: web usa las CSS exactas; Android,
  Linux y el runner JS aproximan con tres familias distintas (ADR-0169).

## Verificación (2026-10-12, host Linux GTK4 4.14.5 / QuickJS-ng)

- `bun run test:tck-linux`: sesión **35/35** (29 + 6 de host), módulos
  **17/17**. Antes de los fixes: eco hostil FAIL (timeout — JSON
  inválido descartado) y ack FAIL (`acked 0/3`).
- CLI qjs + hermes: sesión 29/29; paridad 82/82 (incluye `module-tck`
  con el eco hostil en ambos motores).
- `test-host-abi.test.ts`: tabla = interfaz `NativeBridge` = globals =
  canales usados por `src/` y despachados por Linux y Android.
- Gates negativos del runner: contrato desalineado (`dlAbi=10 ≠ 11`) y
  host sin `TCK-END` → FAIL.
