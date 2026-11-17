# ADR-0214 — Servidor dev web con auto-reload (SSE)

Fecha: 2026-11-15 · Estado: aceptado

## Contexto

`elur dev --target web` solo reescribía `targets/web/dist/`; el
desarrollador tenía que servir el directorio y refrescar a mano. P1.7
seguía debiendo el reload web.

## Decisión

En `elur dev --target web` (sin `--ssr`), arrancar un servidor estático
con Bun:

- puerto `--port` o `3419` (SSR conserva `3418`);
- sirve `targets/web/dist/` con MIME por extensión, fallback SPA a
  `index.html` y guard anti-path-traversal;
- inyecta en el HTML servido un `<script>` mínimo que abre
  `EventSource("/__elur_dev")` y hace `location.reload()` al recibir
  `reload`;
- `/__elur_dev` es un stream SSE; cada rebuild web hace broadcast de
  `reload` a los clientes conectados;
- `--no-serve` conserva el comportamiento anterior (solo rebuild);
- el servidor y los clientes se cierran en `exit`/`SIGINT`/`SIGTERM`;
- si el puerto está ocupado, se loguea y el loop de rebuild sigue.

No se inyecta nada en `dist/`: la transformación es solo en la
respuesta HTTP, así el artefacto de build queda limpio.

## Alternativas descartadas

- **WebSocket** — SSE es unidireccional y suficiente para reload; menos
  código y sin dependencias.
- **Modificar `dist/index.html`** — contaminaría el artefacto y
  requeriría reescribirlo en cada build.
- **Dependencia livereload externa** — el proyecto evita dependencias
  de tooling innecesarias.
- **HMR con preservación de estado** — el contrato de hot reload con
  snapshot ya existe para Android (`devSeq`); web full reload es el
  primer paso.

## Consecuencias

- `elur dev --target web` abre `http://localhost:3419` y recarga al
  guardar.
- `--no-serve` permite usar un servidor propio.
- Sin cambios en build, runtime, matriz ni APIs de la app.

## Verificación

- `curl http://localhost:3429/` → HTML con `__elur_dev` inyectado.
- SSE conectado (`data: connected`); tras modificar un fichero fuente,
  el rebuild emite `data: reload`.
- Suite unitaria, paridad y gates doc.
