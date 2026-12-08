# `@elurjs/permissions`

Capa programática universal de permisos del SO para **Elur Universal** (`Android`, `Web`, `Linux`, `Windows`) con auto-registro automático en el motor declarativo interno de permisos de SDUI v2 / A2UI v1.0 (`ADR-0242`).

## Instalación

```bash
bun add @elurjs/permissions
```

Importar el paquete registra automáticamente `PermissionEvaluator` en `@elurjs/universal/sdui` (habilitando `onMount`, `onFocus`, `requiresPermission`, `action.permission` y push `requestPermission`).

## API principal

- `checkPermission(name)` / `requestPermission(name)` → `Promise<PermissionStatus>` (`"granted" | "denied" | "permanently_denied" | "prompt" | "restricted" | "unavailable"`)
- `checkPermissions(names)` / `requestPermissions(names)` → mapa de estados
- `openAppSettings()` → `Promise<boolean>`
- `createPermissionEvaluator()` / `createMemoryPermissionEvaluator(initial?, opts?)`
- Catálogo estándar (`STANDARD_PERMISSIONS`): `location`, `location_precise`, `location_background`, `camera`, `microphone`, `notifications`, `photos`, `contacts`, `calendar`, `bluetooth`.
