# ADR-0184: SDUI — consumidor de referencia, módulo `http` y gateway

Fecha: 2026-10-14 · Estado: aceptado

## Contexto

La Capa 8 (SDUI, ADR-0182) tenía el envelope, el dialecto y el lowering
implementados, pero ningún consumidor recorría el ciclo completo
fetch → negociación → firma → montaje. ADR-0182 §pendientes listaba
"consumidor de referencia" como requisito de cierre: sin él, el
contrato no puede certificar que un host real negocia, verifica y
monta documentos servidos.

Además, el cliente necesita transporte en motores embebidos: el backend
nativo es DOM-free y no tiene `fetch`. La capacidad de red vive en el
host, que ya expone módulos por el contrato ADR-0076.

## Decisión

### Consumidor de referencia

`examples/sdui-demo/` implementa el ciclo declarado:

1. `mergeDeclaredModules` + `host.modules.negotiate` — `http` y
   `crypto` entran como módulos opcionales; ausentes negocian
   `unavailable` sin abortar el mount (ADR-0100).
2. `profileFromRuntime(host.versions(), {manifest})` construye el
   perfil (versiones de contrato + digest FNV-1a del manifiesto
   resultante — la negociación del gateway es por conjunto de
   capabilities, no por versión única).
3. `fetchServed` → `POST {gw}/serve {doc, profile, etag?}`.
4. Firma verificada vía `moduleVerifier` (comando `crypto.verify` del
   host — el motor embebido no tiene WebCrypto).
5. `materializeServed` → `mountRoot` por el reconciler de siempre —
   no hay renderer paralelo.

### Módulo host `http`

`src/sdui/httpModule.ts` declara el def (`request` → `{status, body}`)
y `httpTransport(entry, opts)` fábrica del transporte inyectable del
cliente. Binding: `ElurHttpModule.kt` (HttpURLConnection, cola worker,
timeout 10 s, body ≤ 4 MiB). Sin binding, la entrada negocia
`unavailable` y `httpTransport` devuelve `null` — fail-closed, nunca
un sentinel "siempre OK".

### Gateway de referencia

`src/sdui/gateway.ts` + `cli/sdui.mjs serve` (`POST /serve`): sirve
`mode:"live"` (envelope + firma) o `mode:"static"` (IR ya bajado y
downleveleado según el perfil), responde 304 ante `etag` vigente y
rechaza con `diagnostics` ante política (`--require-sig`,
`--reject-*`).

## Consecuencias

- El consumidor destapó y fijó tres bugs de host que los unitarios no
  veían: raíz persistente ausente en el mirror Yoga (`parentId: 0`),
  filas de lista no-virtual colapsadas a `height:0`, y
  `ES6BlockScoping` inactivo en Hermes (ADR-0183).
- `crypto.verify` negocia por probe de provider real: API 35 con
  Conscrypt sin EdDSA usa el provider `eddsa`; sin provider la
  capacidad negocia `unavailable` (fail-closed).
- La política de seguridad del cliente quedó inicialmente en flags
  (`requireSig`, `verify`); ADR-0185 la consolida en `SduiPolicy`
  (keyring, anti-replay, grants, egreso).

## Verificación

Emulador API 35 (2026-10-14): mount live firmado, revalidación
`etag` → 304, lista nativa con `scrollFx` evaluado en contexto UI,
máquina `flujo` conducida por `send`, y superficie A2UI como segunda
raíz. Suite: 1102 tests, paridad QuickJS+Hermes en cada contrato.
