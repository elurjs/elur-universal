# ADR-0077 — Manifiesto de plugin `elur.plugin.json` y `elur plugin sync`

Estado: aceptado — 2026-09-26 · implementa la capa 2 del contrato de
módulos (`docs/propuestas/modulos-nativos.md` §8.4/§14, decisión D-A
aplicada al artefacto de empaquetado). Sin bump de ABI — el wire ya es
v3 (ADR-0076); el manifest es metadato de paquete, no mensaje.

## Contexto

La capa 1 fijó el wire y la negociación, pero nada enlazaba lo que un
módulo **declara** (el `NativeModuleDef` en TS) con lo que un paquete
**publica** (su binding host por plataforma). Sin ese artefacto, la
verificación clase↔exports↔ABI queda en la cabeza del autor del plugin,
y la app no puede saber si el paquete que instaló realmente implementa
el módulo que declara en `services.modules`. Además el tipo
`PluginManifest` de ABI v2 (`targets.{android,ios,web}`) no reflejaba
la forma que la spec §14.1 fijó para el JSON (`moduleName`,
`platforms[]`, `exports.*` espejo del def, `fallback`).

## Decisión

### `elur.plugin.json` es generado, nunca autoría (D-A)

El def TS es la única fuente de verdad; el manifest se deriva de él de
forma determinista (`src/native/pluginManifest.ts`):

```ts
defToPluginManifest(def, { name: "@elurjs/camera", fallback })
    → PluginManifest
```

`name` (paquete npm) y `fallback.web` (D-F) son datos del paquete, no
del def — entran como opción de la generación. Todo lo demás sale del
def: `moduleName = def.name`, `abiVersion`, `version`, `platforms`
(default: todas las de `PLATFORM_NAMES`), `capabilities`,
`permissions` (sus `id`), y `exports` cuyas claves espejan los campos
del def — `commands`/`hostObjects`/`platformViews`/`sharedMemory` — para
que el diff def↔manifest sea mecánico (v4.1 usaba `"views"`, unificado).

`platforms` absorbe el `targets` del manifest v2: los detalles por
plataforma (minSdk, minVersion) viven en la carpeta/build de cada
plataforma del paquete, no en el manifest.

### Verificación anti-deriva en tres niveles

```text
checkPluginManifestShape(m)   — forma: campos requeridos, platforms
                                dentro de PLATFORM_NAMES, exports.*[]
verifyPluginManifest(m, def)  — deriva: m regenerado vs el def de hoy;
                                lista de divergencias (vacía = sync)
checkDuplicateCapabilities(m…)— linter de workspace: una capability no
                                puede ser reclamada por dos paquetes
```

Un def inválido no produce manifest — `defToPluginManifest` corre
`defineNativeModule` antes de emitir (fail-loud en origen).

### CLI — `elur plugin manifest|check|sync` (`cli/plugin-manifest.mjs`)

```bash
elur plugin manifest <defFile.ts> [--export N] [--pkg @s/n] [--web e]
elur plugin check    <defFile.ts> [--export N] [--manifest f]  # deriva→1
elur plugin sync     <dir...>    # todos los elur.plugin.json bajo dir
```

`sync` localiza el def de cada manifest (los `.ts` vecinos del paquete
que exporten un def con `name == moduleName`), regenera y compara;
reporta capabilities duplicadas entre todos los manifests encontrados.
Plataforma declarada sin carpeta `<pkg>/<platform>/` → warning (los
módulos internos del framework tienen su binding en `targets/<p>/` —
el aviso señala precisamente qué queda por empaquetar).

`plugin create`/`plugin add` de la spec §14.2 quedan fuera — son
scaffolding/instalación, no parte del contrato anti-deriva.

### Registro de apps: sigue siendo explícito

Nada en esta capa autodetecta módulos como mecanismo de registro —
`services.modules` (ADR-0076) sigue siendo la declaración de la app.
El manifest sirve para *verificar* lo que el paquete declara, no para
registrar en su nombre.

## Consecuencias

- `PluginManifest` cambia de forma (nadie lo consumía — era tipo
  huérfano desde v2).
- `i18nModuleDef`/`stateModuleDef` declaran `platforms: ["android"]`
  — el manifest de i18n (`src/i18n/elur.plugin.json`) ya existe y
  `check`/`sync` lo verifican; el warning de carpeta `android/` ausente
  documenta que su binding sigue en `targets/android/` hasta la
  extracción a `@elurjs/i18n` (la deuda deja de ser de contrato/tooling
  y pasa a ser solo de empaquetado).
- `elurNative` bundle expone las 4 funciones (paridad QJS/Hermes).
- `src/native/index.ts` es barrel solo para el bundle — la API pública
  sigue exportando por archivo en `src/index.ts`.

## Alternativas descartadas

- **Manifest autoría + def generado** — invierte D-A (el TS es fuente);
  dos artefactos editables derivan entre sí, exactamente el problema
  que el sync existe para detectar.
- **`targets: {android:…}` del manifest v2** — detalle por plataforma
  que pertenece a la carpeta de la plataforma, no al JSON; mezclaba
  metadato de paquete con build.
- **Auto-registro desde manifests instalados** — la propuesta §8.5 ya
  descartó auto-descubrimiento: el host no debe conjeturar qué módulos
  quiere la app; el manifest verifica, no registra.
- **`plugin sync` reescribiendo manifests** — regenerar silenciosamente
  oculta la deriva en vez de reportarla; `manifest`/`check` separados
  hacen explícita la intención (regenerar vs verificar).
