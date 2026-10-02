# ADR-0102 — Merge de permisos `plugin.json` → `AndroidManifest` en build

Estado: implementado — 2026-09-30

## Contexto

ABI v5 declaró `permissions` en el def y el comando estándar
`permission.request` (ADR-0093) — el host atiende el diálogo del SO.
Pero el permiso solo se materializa en el `AndroidManifest.xml` de la
app si alguien lo escribe ahí a mano: sin él, `permission.request`
falla en runtime aunque el contrato esté bien. RN/Gradle resuelve esto
con el manifest merger: el `AndroidManifest.xml` de cada librería se
fusiona al de la app automáticamente.

## Decisión

`elur build --target android` fusiona permisos desde los
`elur.plugin.json` de los paquetes presentes en el grafo del bundle:

1. El resolver (ADR-0101) registra los paquetes que entraron al bundle.
2. Lee cada `plugin.json` → `permissions[].android` →
   `<uses-permission>` en el manifest de la app — idempotente, sin
   duplicados entre rebuilds.
3. `elur plugin check` compara manifest resultante vs defs —
   divergencia = error de build.

## Consecuencias

- La app no repite permisos: declarar el módulo (import, ADR-0100) ya
  arrastra el permiso al manifest — cierra el ciclo
  def → manifest → runtime.
- Sin esta pieza el modelo tiene un hueco visible: el comando estándar
  funciona pero el permiso nunca se materializa.
- Spec: `docs/propuestas/modelo-de-consumo.md` §8. Implementado en
  `cli/gen-host-integration.mjs` (`mergeAndroidManifestPermissions`),
  invocado por `elur build --target android` — verificado con
  `@elurjs/location` (ACCESS_COARSE_LOCATION materializado en el
  manifest del consumidor).
