# Ejemplo oficial `crud-ai` (ADR-0242)

Aplicación de referencia completa que combina:

1. **Auth de usuario real (`POST /api/login` → JWT HS256)** verificado en el Data Plane del Gateway (`createJwtUserAuthenticator` + `requireUserAuth: true`).
2. **Sesiones multi-usuario aisladas**: `juan` y `maria` ven superficies `"home"` y streams SSE (`/stream`) completamente independientes.
3. **CRUD real sobre SQLite** (`GET/POST/PATCH/DELETE /api/tasks`) tanto desde REST híbrido (`useQuery` / `useMutation` en [client.ts](./client.ts)) como desde acciones A2UI con mutaciones declarativas (`POST /action` → `gw.onAction`).
4. **Subida de archivos `multipart/form-data`** (`ElurFormData` + `ElurFile` → `POST /api/upload`).
5. **Agente MCP** operando en vivo sobre las mismas tareas (`POST /mcp`).

## Ejecución rápida

```bash
bun examples/crud-ai/server.ts
# Usuarios demo: juan/secret y maria/secret
```
