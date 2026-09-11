# ADR-0022: deep links / App Links — `__elur_deeplink` → router.push

## Contexto

El `HistoryAdapter` (Contrato A) ya define el canal plataforma→router
(`HistoryIntent{push,url}`), pero en Android el host nativo habla al
bundle por `callHandler*` (convención `__elur_*`), no por un adapter
formal. El plan §1.3 pedía "NativeIntentAdapter con App Links reales
end-to-end".

## Decisión

**Convención `__elur_deeplink` en vez de un adapter JS paralelo.**

- Host → JS: `callHandlerWithString("__elur_deeplink", path+query)`.
  El host normaliza: `intent.data` (Uri) → `path + "?" + query`; el
  **host del deep link se descarta** — el router navega en path-space
  (`elur://app/detail/42` y `https://app.elur.dev/detail/42` llegan
  ambos como `/detail/42`).
- JS (`targets/android/entry.ts`): `handlers["__elur_deeplink"]` →
  `router.push(path)`. La pila sintética (entry `parent`) construye
  parent→top — back desde el destino va al padre, no cierra la app.
- Manifest: `launchMode="singleTop"` (links en caliente → `onNewIntent`
  sin recrear la activity) + intent-filter `elur://app/*`.
  App Links verificados (`https` + `autoVerify`) quedan documentados —
  exigen dominio real con `assetlinks.json` (deploy, no código).
- Timing: `bridge.init` evalúa el bundle síncrono (handlers ya
  registrados) → `dispatchDeepLink(intent)` corre después del init;
  en caliente, `onNewIntent` re-dispatchea.

## Alternativas descartadas

- **HistoryAdapter JS para Android**: el adapter asume eventos tipo
  popstate; en Android el canal ya existe (callHandler) y es síncrono —
  un adapter añadiría indirección sin capacidad nueva. El vocabulario
  `__elur_*` ya era la convención (`__elur_back`, `__elur_tab:<id>`).
- **Parsear el deep link en JS** (recibir la URI completa): el host
  tiene el Uri parseado nativamente; pasar path+query evita un parser
  de URLs en el bundle embebido (QuickJS ES5 sin `URL` completo).

## Verificación

- `compileDebugKotlin` OK — `dispatchDeepLink` + `onNewIntent` +
  manifest singleTop/filters.
- Router: el push de path con `parent` → synthetic stack ya cubierto
  por tests de router (`entry-N` parent→top, back al padre).
- Verificación end-to-end en emulador/dispositivo: pendiente (sin
  hardware en este entorno) — `adb shell am start -a VIEW -d
  "elur://app/detail/42"`.
