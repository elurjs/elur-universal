# `@elurjs/location`

Plugin de geolocalización one-shot para **Elur Universal** (`Android`, `Web`, `Linux`; `ADR-0076`/`ADR-0082`).

## Instalación

```bash
bun add @elurjs/location
```

Declara `ACCESS_COARSE_LOCATION` automáticamente en `AndroidManifest.xml` vía `elur.plugin.json`.

## API principal

- `locate(entry?)` → `Promise<{ lat: number; lng: number; accuracy: number | null } | "denied" | "unavailable" | null>`
- `requestLocationPermission(entry?)` → `Promise<boolean>`
- `locationModuleDef` — definición de módulo auto-declarada al importar el paquete (`index.web.ts` registra automáticamente el backend `navigator.geolocation` en Web).
