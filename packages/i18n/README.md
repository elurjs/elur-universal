# `@elurjs/i18n`

Internacionalización, formato de números/fechas, pluralización CLDR y zonas horarias con DST para **Elur Universal** (`ADR-0078`/`ADR-0136`, 100 % DOM-free compatible con QuickJS-ng, Hermes y Web).

## Instalación

```bash
bun add @elurjs/i18n
```

## API principal

- `createI18n(opts)` / `createI18nSync(opts)` — instancia reactiva sobre signals con cambio de locale en vivo.
- `formatNumber`, `formatDate`, `selectPlural`, `formatMessage`, `parseMessage`, `matchLocale`, `langDir`.
- `queryHostInfo()` / `i18nModuleDef` — consulta locale, timezone y dirección RTL del host nativo (`Android`, `Linux`, `Web`).
