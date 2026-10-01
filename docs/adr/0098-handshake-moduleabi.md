# ADR-0098 — `moduleAbi` declarado por el host en el handshake

Estado: aceptado (implementado) — 2026-09-30

## Contexto

`ModuleHello` (spec §6.2) declara `sessionId`, `platform`, `primitives` y
`modules` — lo que el host soporta — pero **no declaraba el ABI de
módulos que el host implementa**. Un host compilado contra ABI viejo
(pre-v5: sin `threading`, sin `permission.request` estándar, sin
`SharedRegionDecl` DSL) se negociaba igual que uno actual: los módulos
presentes daban handle y las divergencias de comportamiento aparecían
como fallos de runtime — drift silencioso entre JS y host.

## Decisión

El host declara `moduleAbi` en el hello y `negotiate` lo verifica contra
`NATIVE_ABI_VERSION` del bundle JS:

- `moduleAbi` ausente (host pre-v5) o distinto → `negotiate` marca el
  mismatch: los handles devueltos son sentinel
  `{status:"unavailable", reason:"abi_mismatch"}` y los `required` caen
  en `missing` — la negociación falla ruidosa, no negocia a medias.
- Emisores del hello: `ModuleRegistry` Android
  (`MODULE_ABI_VERSION = 5`), `createWebModuleRuntime` (web, mismo
  `NATIVE_ABI_VERSION` compilado), y todo `TestHost`/fixture debe
  declararlo.

Es fail-loud simétrico al lado JS: el def declara `abiVersion` (el ABI
que el módulo exige) y ahora el host declara `moduleAbi` (el ABI que el
host implementa). El match exacto es la única forma de probar un
módulo.

## Consecuencias

- Tests: unit (missing/mismatch → `abi_mismatch`), paridad
  (`native-module.js`, qjs + hermes), JVM (`hello` lleva `moduleAbi =
  MODULE_ABI_VERSION`).
- Cualquier host nuevo (iOS, desktop) debe declarar `moduleAbi` — es
  parte del contrato de hello, documentado en spec §6.2.
- Descartado: negociar el mínimo común (`min(jsAbi, hostAbi)`) — el
  contrato no es feature-negotiable por partes: un host ABI 4 no
  despacha `worker` ni atiende `permission.request`; anunciarlo como
  "parcialmente compatible" sería drift con otro nombre.
- Bump ya hecho: `NATIVE_ABI_VERSION` pasó 4→5 con ADR-0092/0093/0094;
  este ADR fija que el host lo declara — no requiere bump adicional.
