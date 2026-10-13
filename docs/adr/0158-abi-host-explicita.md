# ADR-0158 — ABI de host explícita: `BRIDGE_ABI_VERSION`, contrato de hilos y plataforma declarada

Estado: implementado (constante + reporte en handshake). Desde
ADR-0172 la superficie normativa es `src/backends/native/hostAbi.ts`
(Apéndice I generado) y el host declara `bridgeAbi`; la propuesta
`docs/propuestas/targets-nativos-nuevos.md` §2 queda como antecedente.

## Contexto

Tras el rename `backends/android` → `backends/native` (2026-10-07) el
backend JS es compartido por todo host embebido. La superficie del host
object `ElurBridge` (~15 métodos + caps opcionales + canal `__elur_*`)
era el contrato más importante sin versión propia: los contratos de
datos que viajan sobre ella (IR, DL ABI, EVENT_CONTRACT, NAV_STATE…)
están pineados y se verifican en el handshake, pero el **conjunto de
métodos + sus firmas + su semántica de hilos** no tenía identidad. Un
host que implementa la superficie de otra época (firma vieja, threading
equivocado) fallaba en el primer flush o peor — silencioso.

## Decisión

1. **`BRIDGE_ABI_VERSION = 1`** exportada de `src/backends/native/index.ts`
   y reportada en el handshake (`[elur] runtime: … bridgeAbi=N`) junto a
   ir/dlAbi/nav. Bump obligatorio cuando: se añade/retira un método
   obligatorio, cambia una firma, o cambia la semántica de hilos de
   §"Contrato de hilos". Los métodos opcionales ya se detectan por
   caps — la versión cubre **cambios de significado**, no de presencia.
2. **`platform` declarada por el host** — mismo patrón que `engine`
   (ADR-0044): el host object puede llevar `platform?: string`
   ("android"|"ios"|"linux"|"windows"|"desktop") y el fallback de
   `Platform.OS` sin define la consume; ausente → "android" (legacy).
   En bundle el define `__ELUR_PLATFORM__` gana siempre.
3. **Contrato de hilos** — normativo, aplica a todo host presente y
   futuro:

   | Regla | Detalle |
   | --- | --- |
   | Hilo JS único | Solo el hilo dueño del engine llama métodos del bridge y recibe handlers `__elur_*`. El host **nunca** entra al engine desde su hilo UI. |
   | `flush*` | El host puede consumirlo síncrono (in-process) o despachar al hilo UI — el apply al árbol de widgets ocurre siempre en el hilo UI del host. El ack (`__elur_commit_ack`) viaja del hilo UI al hilo JS tras el apply. |
   | Medida | La medida intrínseca de hoja corre en el hilo UI del host. El patrón collect→drain (encolar medidas mientras la vista no existe, drenar post-apply) es **interno del host** — el JS solo ve el resultado síncrono. Timeout+drain del Android es una implementación del patrón, no parte del contrato. |
   | `requestFrame` | `__elur_frame` se entrega en el hilo JS; un disparo por llamada, sin coalescing del lado del host. |
   | `setTimer`/`clearTimer` | `__elur_timer` se entrega en el hilo JS. |
   | `callCommand` | Nunca bloquea el hilo JS; la respuesta llega por `__elur_module_result` — asíncrono por contrato. |
   | `uiWorklet*` | El contexto UI es un **segundo engine** que vive en el hilo UI del host — es la única excepción permitida a "host no entra a engines desde UI". Sus resultados viajan al hilo JS por `__elur_uiwk`. |
   | Eventos | `__elurCallHandler` y demás handlers se entregan serializados en el hilo JS; el host nunca los invoca concurrente. |

4. **Binding de módulos en hosts nuevos**: in-process con host objects
   en el engine (mismo contrato wire, reply por `__elur_module_result`)
   como forma inicial; bindings compilados (`.so`/Swift/C++/WinRT) son
   una optimización posterior — el TCK de 23 checks es la conformidad
   en ambos casos. El codegen hoy emite Kotlin; extenderlo a cada
   lenguaje de host es trabajo del target, no del contrato.

## Consecuencias

- `src/backends/native/index.ts`: `BRIDGE_ABI_VERSION` + `platform?: string`
  en `NativeBridge` + reporte en `versions()`/línea de boot.
- `src/platform.ts`: `PlatformName` gana `"linux"|"windows"`,
  `isNative` los cubre, `Platform.select` acepta las claves, y el
  fallback consume `ElurBridge.platform`.
- Ningún cambio de wire: la versión viaja en el handshake diagnóstico,
  no en el Display List ni en envelopes.
