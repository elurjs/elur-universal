# ADR-0103 — Registrant de módulos generado + ownership híbrido del proyecto nativo

Estado: implementado — 2026-09-30

## Contexto

Dos huecos de tooling detectados al definir el modelo de consumo:

1. **Registro manual**: la app escribe `registerModule(ElurXModule(this))`
   a mano en MainActivity. Con paquetes de terceros esto no escala —
   RN lo resolvió con `PackageList` autogenerado y Flutter con
   `GeneratedPluginRegistrant`.
2. **Ownership**: `targets/android` hoy es el host de desarrollo del
   framework; un consumidor necesita su propio proyecto nativo sin
   decidir si copiarlo a mano (RN bare) o no tocarlo nunca (Expo
   managed).

## Decisión

1. **`bindings` en `elur.plugin.json`** declara la clase host por
   plataforma (`android: {class, ctor}`, `ios: {class, framework}`).
   `elur build` emite `ElurModuleRegistrar.kt` (y su par Swift) que
   registra todos los módulos del grafo — generado, nunca editado;
   `MainActivity` lo invoca una vez. `plugin check` verifica que la
   clase existe en los sourceSets y el ctor es satisfacible.
2. **Ownership híbrido**: `elur create` materializa el proyecto nativo
   del usuario desde template con marcadores (`{{applicationId}}`,
   `{{scheme}}`…) — editable pero regenerable; `elur doctor` reporta
   deriva contra la versión del framework. El manifest del template ya
   carga las decisiones de host que no deben reescribirse (singleTask
   por globals compartidos, configChanges, adjustResize).

## Consecuencias

- El consumidor escribe cero Kotlin para instalar un paquete — importar
  en JS basta (cadena completa: import → declareModule → registrant →
  manifest merge → TCK).
- La generación es determinista (orden por nombre de paquete); el
  registro manual sigue disponible como escape explícito.
- AAR de paquetes (publicación futura) convive: el registrant también
  puede emitirse desde manifests de AARs.
- Implementado: `bindings` en plugin.json + `ElurModuleRegistrar.kt`
  generado (`cli/gen-host-integration.mjs`) + `elur create` (template
  del proyecto nativo) + `elur doctor` (checks de entorno).
- Spec: `docs/propuestas/toolchain-y-distribucion.md` §2/§6.
