# ADR-0074 — Perfil i18n: formateo DOM-free con datos CLDR embebidos

Estado: aceptado — 2026-09-25 · hallazgo U20 (auditoría v4.1 §12.6)

## Contexto

`typeof Intl` es `undefined` en QuickJS-ng y en el Hermes del par
declarado — los motores embebidos no exponen ECMA-402. Delegar el
formateo en el host abriría dos huecos: divergencia por versión de ICU
del dispositivo (el mismo locale produce strings distintos según el
CLDR que el host lleve) y una llamada nativa asíncrona por string —
incompatible con el render síncrono de templates.

## Decisión

El formateo es una **capacidad declarada del framework**, no del host:
`src/i18n/` implementa un subconjunto ECMA-402 + MessageFormat-lite en
JS puro sobre `LOCALE_DATA` (patrones, dígitos, reglas plurales CLDR,
separadores y marcas bidi derivados de la salida observada). Mismo
código + mismos datos → salida idéntica por locale en web, QuickJS y
Hermes **por construcción**, verificada por el corpus.

**El host solo aporta contexto, nunca formato** — dos datos que JS no
puede derivar:

- `locales`: preferencia BCP-47 del sistema (ordenada).
- `tzOffsetMinutes`: offset de zona a sumar a UTC.

En embedded viaja por el módulo nativo `"i18n"` (`ElurI18nModule`,
comando `info` — sin permisos, respuesta síncrona a `callCommand`);
en web se sintetiza desde `navigator.languages` + `getTimezoneOffset`.
Sin módulo → `I18N_FALLBACK` (`en-US`/UTC): la app nunca se queda sin
texto; la negociación cae al `fallbackLocale` declarado.

**Contrato del corpus** `tests/i18n/corpus.json` (`I18N_PROFILE_VERSION 1`):
generado una vez con el `Intl` de Node/V8 como referencia ECMA-402 para
los 3 locales del perfil (en-US, es-ES, ar-EG — latn, agrupación
mínima=2, dígitos árabes+marcas bidi+6 categorías plurales). Si una ICU
distinta discrepa, el corpus congelado manda: la igualdad entre motores
es el invariante, no la deriva del CLDR del host.

**Superficie del perfil v1**: number (decimal/percent/currency),
date (short/medium/long/full + time short), plural (reglas CLDR
`n,i,v` con `%`, `&`, `,`), dir (ltr/rtl por lengua), MessageFormat-lite
(`{arg}`, `{arg,number|date}`, `{arg,plural,...}`, `{arg,select,...}`,
`#`, `''`). Añadir locales/estilos = regenerar el corpus + bump de
`I18N_PROFILE_VERSION` + ADR.

**Servicio en mounts** (U16): `services.i18n = {messages, fallbackLocale,
hostInfo?}` → `handle.i18n` (`I18n`: `t/number/date/plural/dir/locale/
setHostInfo`). Embedded negocia `hostInfo` por el módulo tras el mount
y `ready` cubre esa negociación — tras `ready`, locale/tz son los del
sistema o el fallback explícito.

## Verificación (2026-09-25)

- `test-i18n`: 51/51 casos del corpus en 3 locales + mensajes +
  matching + tz.
- `tests/parity/i18n.js`: 55/55 en QuickJS-ng **y** Hermes (par clone
  `hermesc@e759604b51f0`/`hermes@024718d876c9`) — byte-idéntico al
  corpus.
- TCK on-device: `TCK-I18N PASS` en **ambos** engines —
  `locale=en-US num="1,234,567.891" date="Sep 25, 2026" plural="2 items"
  dir=ltr`, negociado desde `LocaleList` del sistema por el módulo.

## Alternativas descartadas

- **Delegar en Intl del host**: inexistente en los engines embebidos;
  y donde exista (V8 web, ICU Android) la versión de CLDR decide el
  string — la aceptación exige *idénticos*, no *parecidos*.
- **Formato por `callCommand`**: una invocación async por string; el
  render de templates es síncrono. Solo se delega contexto (locales+tz),
  una vez, dentro de `ready`.
- **Bundlear el Intl polyfill completo** (~200KB+ de datos CLDR): el
  perfil declara 3 locales — los datos completos no son auditables ni
  verificables por corpus.

## Pendiente honesto

- 3 locales declarados; añadir uno exige datos derivados de la salida
  CLDR + casos de corpus (el perfil no pretende cubrir ECMA-402 entero).
- MessageFormat-lite no cubre `offset`, plurales anidados ni
  `selectordinal` — extender = contrato nuevo.
- Timezone: solo offset fijo por sesión — no reglas DST por fecha ni
  zona nombrada; suficiente para el render de la sesión actual.
