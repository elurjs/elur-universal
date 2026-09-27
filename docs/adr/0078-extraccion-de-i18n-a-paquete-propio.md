# ADR-0078 — Extracción de i18n a `@elurjs/i18n`

Estado: aceptado — 2026-09-26 · ejecuta la deuda documentada en
`docs/deuda/i18n-libreria-separada.md` tras desbloquearla con la capa
1 (ADR-0076) y la capa 2 (ADR-0077) del contrato de módulos. Cambio de
superficie pública: `HostServices.i18n` y `MountHandle.i18n` se
eliminan — el framework deja de conocer el dominio.

## Contexto

i18n era la única capacidad de dominio acoplada al core: el mount la
creaba desde `services.i18n` (`U20/ADR-0074`), `MainActivity`
registraba `ElurI18nModule` incondicionalmente como clase del propio
paquete `com.elur.universal`, y la negociación con el host la hacía
`loadI18nHostInfo` desde `embedded.ts`. Con capa 1+2 ya existe todo lo
que una librería necesita para declararse sola: `services.modules`
(required/optional con handshake verificable) y `elur.plugin.json`
como artefacto anti-deriva.

## Decisión

### El paquete vive en `packages/i18n/` (bun workspace)

```text
packages/i18n/
├── package.json         @elurjs/i18n — exports "." y "./host"
├── elur.plugin.json     manifest anti-deriva (raíz del paquete)
├── src/                 index.ts, data.ts, format.ts, messages.ts,
│                        host.ts — DOM-free, TS autoría
└── android/src/main/java/com/elurjs/i18n/ElurI18nModule.kt
```

`framework/package.json` declara `"workspaces": ["packages/*"]` +
`"@elurjs/i18n": "workspace:*"` — los consumidores del repo importan
`@elurjs/i18n` (el mismo specifier que post-publicación). El paquete
importa el contrato de módulos por ruta relativa
(`../../../src/native/module`): `NATIVE_ABI_VERSION`/`ModuleEntry` son
co-versionados con el repo — al publicar, pasa a dependencia normal.
Vite/vitest resuelven el symlink del workspace sin configuración;
`vite` quedó declarado como devDependency (era peer fantasma que el
re-install con workspaces dejó de hoister).

### API del paquete

```ts
await createI18n({ module, hostInfo, messages, fallbackLocale })
createI18nSync({ messages, requested, tzOffsetMinutes, fallbackLocale })
```

`createI18n` es async y resuelve en orden: `hostInfo` explícito →
`requested`/`tzOffsetMinutes` → negociación por la `ModuleEntry`
entregada (`invoke("info")` en el handle, sentinel → fallback) →
`I18N_FALLBACK`. `createI18nSync` conserva el constructor puro para
tests/corpus sin negociación. `loadI18nHostInfo` desaparece — su
trabajo lo hace `queryHostInfo` del paquete.

### La app declara, el mount verifica, el paquete negocia

```ts
const mount = mountEmbeddedApp(app, {
    modules: { optional: [i18nModuleDef] },   // declara
});
await mount.ready;                          // handshake verificó
const i18n = await createI18n({
    module: mount.modules["i18n"],            // handle o sentinel
    messages, fallbackLocale: "en-US",
});
```

El framework ya no sabe qué es "i18n": `services.modules.optional`
entrega el handle negociado y el paquete consume el contrato. El
registro host es igualmente explícito: `MainActivity` importa
`com.elurjs.i18n.ElurI18nModule` del paquete (sourceSet del app Gradle
apunta a `packages/i18n/android/`) — la línea `registerModule` es la
opt-in visible de la app.

### Fuera de framework

`HostServices.i18n`, `MountHandle.i18n`, la síntesis navigator/Date de
`mountWebApp` y los re-exports de `src/index.ts` se eliminan — la web
aporte `hostInfo` desde su entry (`navigator.languages`,
`-new Date().getTimezoneOffset()`).

## Consecuencias

- `I18N_PROFILE_VERSION` sin cambio — el corpus ECMA-402 congelado
  sigue siendo el gate (`tests/i18n/corpus.json`, unit + parity + TCK).
- `i18nModuleDef.platforms: ["android"]` — honesto: el único binding
  es el .kt del paquete.
- `elur plugin sync packages` verifica def↔manifest y, al existir
  `android/` en el paquete, ya no emite warning.
- `ElurStateModule` se queda en el framework — `services.state` es
  contrato del mount (persistencia de proceso), no librería.
- `src/i18n/` eliminado por completo; el canal `elurI18n` de `gen:all`
  apunta a `packages/i18n/src/index.ts` y expone
  `createI18nSync`/`i18nModuleDef`/`queryHostInfo` además de la API.

## Alternativas descartadas

- **Paquete hermano fuera de `framework/`** (`elur-universal/i18n/`):
  el repo no tiene package.json raíz — introducirlo rompe el modelo
  "framework único" documentado; `packages/` dentro del paquete raíz
  es el patrón monorepo mínimo que bun resuelve nativamente.
- **`createI18n` síncrono + `loadI18nHostInfo` aparte**: mantiene dos
  entradas y deja la negociación fuera de la API principal — la forma
  `await createI18n({module})` es la que la deuda fijó y unifica el
  caso web (`hostInfo` explícito) en la misma firma.
- **`services.i18n` retenido como atajo**: exactamente el acoplamiento
  que la extracción elimina — el mount no debe conocer dominios.
- **Mover `ElurI18nModule.kt` a un AAR/submódulo Gradle publicado**:
  infraestructura de publicación real; la sourceSet compartida da el
  mismo resultado (el binding viaja con el paquete, la app opta por
  compilarlo) sin registry ni signing — aplazado a la publicación
  externa.
