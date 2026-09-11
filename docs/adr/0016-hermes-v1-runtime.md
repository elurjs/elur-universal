# ADR-0016 — Runtime Hermes V1 en Android: artifacts y jsi

**Estado**: Resuelto (Phase 1)

## Contexto

El documento maestro (§5) fija Hermes como motor de producción y
QuickJS-ng como fallback/debug. `hermesc` del toolchain (npm
`hermes-compiler@latest-v1` = `260318099.0.2`) emite **HBC 99** y el
runtime exige match exacto de versión de bytecode (BCProvider.cpp).

El `hermes-release.aar` del PoC era un runtime de la era RN vieja
(HBC 96) — incompatible con HBC 99: "Wrong bytecode version. Expected".

## Decisión

Vendorizar el runtime oficial standalone en
`targets/android/app/src/main/cpp/hermes-libs/`:

- `libhermesvm.so` desde `com.facebook.hermes:hermes-android:260318099.0.2`
  (mismo build que nuestro hermesc → HBC 99 garantizado).
- `libjsi.so` **compilado por nosotros** desde `jsi.cpp` de
  `hermes@260318099.0.0-stable`. Hermes V1 usa la API `IRuntime&`;
  la `libjsi.so` de `react-android` exporta la vieja `Runtime&` — no
  resuelve los undefined symbols de libhermesvm.
- Headers `hermes/` del prefab del aar + `jsi/` (incl.
  `hermes-interfaces.h`) del mismo branch de hermes.
- `libfbjni.so` vía dependencia Gradle `com.facebook.fbjni:fbjni:0.7.0`
  (libhermesvm lo necesita y además sus clases Java `HybridData`).
- `ANDROID_STL=c++_shared` (DT_NEEDED de libhermesvm).

Bridge `elur-bridge-hermes` (JNI object `ElurBridgeHermes`) implementa
el mismo contrato que QuickJS: `init(renderer, signals, app)`,
`callHandler`, `callHandlerWithString`, `flushPending`, `destroy`.

**`setImmediate` nativo**: el polyfill interno de `Promise` de Hermes
usa `setImmediate` como job scheduler. Se implementa como host function
que encola `jsi::Value` y drena al final de cada entrada JNI
(equivalente a `drain_jobs()` del bridge QuickJS).

**Selección de engine**: `MainActivity` lee el extra `engine` del intent
(`am start -e engine hermes`); default QuickJS hasta que Hermes pase
el hardening de Phase 1.

## Alternativas descartadas

- **C ABI (`hermes_abi.h`)**: diseñado para ser estable y sería el path
  a futuro, pero el JSI C++ ya estaba probado en el PoC y reutilizarlo
  cerraba el gap con menos superficie nueva.
- **`react-android` aar completo**: arrastra toda RN. Solo necesitábamos
  libjsi/libfbjni — y su libjsi es ABI-incompatible de todas formas.
- **Runtime HBC 96 + hermesc viejo**: pin al artefacto viejo del PoC,
  en dirección contraria al toolchain actual.

## Verificación (emulador Pixel_7 x86_64, 2026-09-11)

```
elurSignals eval: 22 ms
elurApp eval:    188 ms (51 KB bundle, source — no .hbc)
[binary-perf] frame=2 ops=58   — render inicial Tasks app
[binary-perf] frame=4 ops=2    — toggle switch "Comprar leche"
[binary-perf] frame=5 ops=44   — nav a tab "Hechas" (tarea movida)
```

Interacción real: switch → `callHandler` → reconciler → `flushBinary`
(ArrayBuffer ABI v2) → decoder Kotlin → lista re-renderizada.

## Pendiente

- Hardening: persistencia de estado de ruta, stress de listas.

## Actualización — camino `.hbc` implementado

`elur build --target android` ahora emite `elurSignals.hbc`/`elurApp.hbc`
(gen-es5 → gen-hbc, HBC 99) a assets. `ElurBridgeHermes.initBytecode`
evalúa bytecode directo (Hermes detecta el magic 0xC61FBC03);
MainActivity usa `.hbc` si existe, source si no. Medición (mismo
emulador): signals 22→0.17 ms, app 188→99 ms de eval.
