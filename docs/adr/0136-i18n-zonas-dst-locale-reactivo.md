# ADR-0136 — i18n: zonas nombradas con DST, locale reactivo y `createI18nSync`

Estado: implementado — 2026-10-06. Aditivo a `@elurjs/i18n`
(`DateOpts.zone`, `zones.ts`); el perfil i18n (`I18N_PROFILE_VERSION`)
no cambia — la zona es resolución de offset, no data nueva.

## Contexto

Mareas necesitaba la **hora local de cada puerto** — no la del
dispositivo. `i18n.date(ms, { tzOffsetMinutes })` ya aceptaba un offset
fijo por llamada, pero Mareas mantenía la regla de horario de verano de
la UE **a mano** (`lastSundayUtc` en `i18n.ts` + `ports.ts`), duplicada
entre SSR y cliente. Además `i18n.locale` era un getter síncrono no
reactivo — cambiar de idioma no re-renderizaba los `${() => i18n.t()}`
de `ui``` — y el arranque normal era asíncrono, rompiendo la
hidratación determinista.

## Decisión

- **`src/zones.ts`** — tabla mínima versionada de zonas con reglas DST:
  - Regla UE (`EU`): último domingo de marzo/octubre a la 01:00 UTC
    (`lastSundayMs` devuelve el domingo a medianoche y la transición
    suma la hora aparte) — cubre `Europe/Madrid` (+1/+2) y afines, con
    `Atlantic/Canary` (+0/+1) como offset base distinto.
  - Regla US (`US`): segundo domingo de marzo 02:00 local / primer
    domingo de noviembre — `America/New_York` y afines.
  - `UTC`/fijas. `zoneOffsetMinutes(zone, ms)` devuelve el offset
    vigente; zona desconocida → `null` (el llamador decide el fallback).
- **`DateOpts.zone`**: `i18n.date(ms, { zone: "Europe/Madrid" })`.
  Precedencia: `tzOffsetMinutes` explícito > `zone` > offset de
  instancia (host). Así una app puede fijar la zona del puerto y seguir
  dejando al host la del dispositivo por defecto.
- **Locale reactivo**: `createI18n`/`createI18nSync` mantienen locale,
  `tzOffsetMinutes` y hostInfo en signals internos; `t()`, `date()`,
  `number()` y `plural()` los leen — `${() => i18n.t(k)}` en `ui``` se
  suscribe y re-renderiza solo al `setLocale`/`setHostInfo`.
- **`createI18nSync(opts)`**: constructor síncrono con `messages`
  inline (sin fetch) — el path determinista para SSR/hidratación.
  `setHostInfo` sigue disponible para actualizar tras la negociación.

## Alternativas descartadas

- Tabla IANA completa embebida: ~600 zonas comprimidas son decenas de
  KB en cada bundle embebido; la tabla mínima cubre las zonas de la app
  de referencia y el formato admite ampliarla sin cambiar la API. Una
  app que necesite otra zona puede pasar `tzOffsetMinutes` o ampliar
  la tabla en un PR propio.
- `Intl` del motor: QuickJS-ng/Hermes embebidos no lo traen — la zona
  tiene que ser data + aritmética, no API de plataforma.
- Locale como signal **público**: exponer el signal invita a mutarlo
  por fuera de `setLocale`; internals reactivos mantienen la API
  síncrona y el estado en una sola puerta.

## Limitaciones

- La tabla DST es mínima (UE + EEUU + fijas); una zona no listada
  devuelve `null` y el caller decide. Reglas históricas pre-epoch de la
  tabla no se modelan.
- `zone` en SSR usa la misma tabla que el cliente — consistente, pero
  si el servidor y el cliente corrieran tablas distintas por versión el
  HTML y la hidratación deberían alinear `I18N_PROFILE_VERSION`.

## Verificación (2026-10-06)

- `tests/unit/test-i18n-zones.test.ts` (9): offsets Madrid invierno/
  verano, Canarias, fronteras de transición UE (+60→+120 en el instante
  correcto), US/NY, zona desconocida/fija, precedencia
  `zone` vs `tzOffsetMinutes`, `t()` reactivo con `setLocale` y
  `setHostInfo`.
- Paridad `dx-authoring.js` — i18n DOM-free, corre en QuickJS/Hermes.
