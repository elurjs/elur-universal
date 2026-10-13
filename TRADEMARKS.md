# Política de marca — Elur

"Elur" y "Elur Universal" son nombres del proyecto de Deiver Vasquez.
No son marcas registradas; esta política define su uso permitido.

## Uso permitido (nominative fair use)

Puedes usar el nombre "Elur" para referirte al proyecto o al formato:
tutoriales, comparativas, ejemplos, "funciona con Elur", "portado a
Elur". Se agradece el enlace al repositorio.

## "Compatible con Elur"

Puedes describir una implementación (host, herramienta o backend) como
**"compatible con Elur"** o **"implementa Elur Universal"** solo si se
cumple una de estas dos condiciones:

1. Publicas un reporte del TCK (`bun cli/run-tck.mjs --host "<cmd>"
   --report reporte.json`) en verde sobre los carriles que declares —
   sesión y módulos como mínimo — con `engine`, `platform` y
   `bridgeAbi` declarados por tu host; **o**
2. La implementación es un fork o derivado directo de un host oficial
   que ya lo cumple.

El reporte debe ser reproducible (se puede publicar el `reporte.json`
en el propio repositorio del host). "Compatible" implica al menos los
carriles declarados; un host puede declarar explícitamente capacidades
opcionales no implementadas (`supportsNativeList`, `supportsSkia`,
`uiWorklet`, …) — eso sigue siendo conforme si el TCK que ejecuta pasa.

## Uso no permitido

- Presentar un producto como "Elur", "Elur oficial" o con logotipos
  derivados de forma que sugiera que es el proyecto original o está
  avalado por su autor.
- Declarar conformidad ("pasa el TCK", "certificado Elur") sin el
  reporte público que lo respalde.
- Quitar los avisos de copyright de forks o derivados.

## Forks y distribución

La licencia Apache-2.0 permite forks libremente. Si distribuyes un fork
con cambios, cámbiale el nombre (o deja claro que es un fork: "X,
basado en Elur") para no confundir a los usuarios sobre qué
implementación reciben.
