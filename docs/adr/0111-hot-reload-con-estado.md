# ADR-0111 — Hot reload con preservación de estado + linter de módulos completo

Estado: implementado — 2026-10-02.

## Contexto

Dos gaps de tooling/contrato quedaban abiertos tras la auditoría
(`docs/PENDIENTES.md` §3):

1. **`elur plugin sync` no verificaba registro** (P8 de la spec
   §8.4/§17.2): el manifest declara `bindings.android.class` pero el
   sync solo validaba shape + deriva def↔manifest — la clase podía no
   existir en el paquete y `gen-host-integration` emitía un registrant
   roto sin que nadie lo detectara hasta compilar la app.
2. **El linter de módulos estaba incompleto** (§14.2): faltaban nombre
   canónico, defs declaradas sin manifest y la clase host real.
3. **Hot reload sin estado**: `elur dev` hacía watch→rebuild→push, pero
   (a) `am start` con el mismo `appAsset` no relanzaba nada —
   `onNewIntent` solo recreaba si asset/engine/toggles cambiaban, así
   que el segundo rebuild en adelante dejaba corriendo el bundle viejo;
   (b) aunque recreara, `finish()+startActivity` no entrega
   `savedInstanceState` → `getRestore` devolvía null → boot fresco.

## Decisión

### Linter (src/native/pluginManifest.ts + cli/plugin-manifest.mjs)

- `MODULE_NAME_RE` + `lintModuleName`: forma canónica
  `^[a-z][a-z0-9]*([._-][a-z0-9]+)*$`; prefijo `__elur` reservado al
  wire interno (MODULE_CTL) — un plugin no puede reclamarlo.
- `lintNativeModuleDef`: nombre + `defineNativeModule` completo —
  eventos sin clase, props fuera del DSL, targets fuera del
  vocabulario y def no JSON-serializable ya eran fail-loud en el def;
  el lint los reporta como errores de paquete.
- `plugin check` corre el lint del def además de la deriva.
- `plugin sync` añade tres verificaciones por manifest:
  - **P8**: `bindings.<p>.class` declarado → el fichero fuente que
    declara la clase debe existir bajo `<p>/` del paquete
    (`<Simple>.kt` en android/, `<Simple>.swift` en ios/) con la
    declaración `class|object|struct <Simple>` — ausente = error, el
    registrant quedaría roto.
  - **declarados-no-registrados**: toda def exportada por un `.ts` del
    paquete que no cubre ningún manifest del mismo dir = error.
  - **paquete sin manifest**: un `.ts` con `declareModule(` bajo un
    `package.json` propio sin `elur.plugin.json` = error (el módulo
    nunca llega al registrant). El scan root queda exento — las defs
    internas del framework viajan por `targets/`, no por plugins.

### Hot reload (cli/dev.mjs + MainActivity + ElurStateModule + web)

- `elur dev` estampa `-e devSeq <ms>` en cada relaunch — trigger
  explícito: `onNewIntent` relanza aunque asset/engine/toggles sean
  idénticos (antes: mismo asset = intent tragado, bundle viejo vivo).
- El relaunch con **mismo asset** (o asset ausente) siembra el
  snapshot vivo: `stateModule.lastSnapshot` →
  `ElurStateModule.pendingHotSnapshot` (holder `@Volatile` de proceso)
  + extra `hotReload=true`. El nuevo `onCreate` consume el holder una
  sola vez como `restoreJson` — la cadena `getRestore` →
  `loadRestoreSnapshot` → `restoreNavStack`/`state.restore` existente
  hace el resto. Un cambio de asset (app distinta) no siembra.
- **Web**: módulo `state` sobre `sessionStorage` (`webStateModule` en
  `src/app/web.ts`) — mismo contrato save/getRestore. `mountWebApp`
  corre el restore gate antes del push inicial; los pushes de
  `restoreNavStack` no tocan `history` (el adapter se conecta después
  — el browser ya retiene esas entradas). Guardias: `getRestore` es
  consume-on-read (un segundo mount en la pestaña no rescata nav
  ajena) y solo restaura si `stack.top.url == location.pathname +
  search` — un mount en otra ruta no es una recreación.
  `services.initialUrl` explícito también corta el restore.

## Consecuencias

- `elur plugin sync` es fail-loud sobre registro: manifest ↔ def ↔
  clase ↔ paquete quedan verificados de punta a punta (P8 cerrado).
- `elur dev --target android` itera con estado: cada rebuild relanza y
  la app vuelve a la misma pantalla con el mismo `services.state`.
- En web un refresh normal también restaura nav+app (misma semántica
  que muerte de proceso en Android — capacidad, no solo dev).
- Sin cambio de wire ni de ABI: `state` mantiene save/getRestore.

## Verificación

- `bun run test -- tests/unit/test-mount-web.test.ts` — 5/5: refresh
  restaura stack [/,/search?q=x] completo; mount en otra URL ignora el
  snapshot.
- Fixture en /tmp: `sync` detecta nombre inválido, clase declarada sin
  fichero y `declareModule` sin manifest (exit 1); los 3 paquetes
  reales (`i18n`/`kv`/`location`) pasan limpios.
- On-device (emulator-5554, hermes): `am start -e devSeq N` →
  `getRestore has=true` en la instancia nueva; snapshot re-persistido
  tras el restore (`save len=37`).
- `assembleDebug` OK (AGP 8.13.2, Kotlin warnings preexistentes).
