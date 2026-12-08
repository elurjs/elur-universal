# `@elurjs/kv`

Almacenamiento clave-valor persistente y reactivo para **Elur Universal** (`Android`, `Linux`, `Web`; `ADR-0076`/`ADR-0082`), usado también por `kvEpochSeqStore` para anti-rollback durable en SDUI/A2UI (`ADR-0228`).

## Instalación

```bash
bun add @elurjs/kv
```

## API principal

- `createKvStore(entry?)` → `{ get, set, del, keys, onChanged, release, backend }`
- `kvModuleDef` / `KV_MODULE` — auto-declarado al importar el paquete (`index.web.ts` registra automáticamente el backend sobre `localStorage` con fallback en memoria en Web/workers).
