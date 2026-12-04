# ADR-0229 — Cadena de Confianza SDUI/A2UI: Root Key → SignedKeyset (TUF) → DelegationToken efímero por agente (UCAN)

Fecha: 2026-12-04 · Estado: aceptado

## Contexto

El keyring estático `TRUSTED_SIGNERS: Record<string, string>` compilado en el binario del cliente (ADR-0185) no escala a escenarios con múltiples agentes IA, rotación periódica o revocación urgente: rotar una llave comprometida obligaba a compilar y publicar una nueva versión en Play Store / App Store, y compartir la misma clave maestra entre todos los agentes impedía acotar el radio de impacto ante prompt injection.

## Decisión

Se introduce `src/sdui/trust.ts` (DOM-free) con una jerarquía verificable de tres niveles sobre Ed25519:

1. **Root Keys (offline / KMS / umbral M-of-N)**:
   - Solo sus claves públicas se pinean en `TrustPolicy.rootKeys`. Nunca firman UI diaria directamente.
2. **`SignedKeyset` (estilo TUF)**:
   - Documento firmado con prefijo `elur.keyset.v1\0` por `>= rootThreshold` Root Keys distintas, con `keysetVersion` estrictamente monótono (anti-rollback `sdui.keyset.rollback`), `aud`, `expiresAt` (`sdui.keyset.expired`), claves activas con roles (`issuer`/`admin`/`delegator`/`signer`) y `revokedKids`.
   - Permite rotar o revocar claves en minutos descargando `/keyset.json` sin recompilar la app.
3. **`DelegationToken` efímero por agente IA (estilo UCAN/Biscuit)**:
   - Certificado firmado con prefijo `elur.delegation.v1\0` por una clave autorizada (`iss`) hacia la clave Ed25519 efímera de un agente (`sub`, `subKid`), acotado por `aud`, `surfaces`, `docs`, `tenant`, `nbf..exp` y `grants`.
   - Los envelopes/frames adjuntan la cadena en `sig.chain?: DelegationToken[]`.
4. **Verificación y atenuación estricta (`verifyTrustChain`, `intersectGrants`)**:
   - `fetchServed` y `verifyA2uiFrames` aceptan `policy.trust: TrustPolicy`.
   - Toda cadena se valida eslabón por eslabón (profundidad máxima `maxChainDepth`, por defecto 3), comprobando revocación (`sdui.trust.revoked`), vigencia (`sdui.delegation.expired`/`not_yet_valid`), alcance de superficie/documento (`sdui.delegation.scope`) y contexto (`sdui.ctx.aud`/`tenant`).
   - `materializeServed` calcula siempre la intersección `clientPolicy.grants ∩ delegatedGrants` (`intersectGrants`, manteniendo `worklets` fail-closed en `[]`): un agente delegado jamás puede ampliar sus permisos sobre los del cliente ni sobre los de su emisor.

## Consecuencias

- Un agente comprometido queda contenido matemáticamente a sus `surfaces`/`docs` y `grants` delegados, y caduca automáticamente al expirar `exp` o de forma inmediata vía `revokedKids` en el siguiente `SignedKeyset`.
- `trustedSigners` plano sigue disponible como modo simple para desarrollo o despliegues de clave única.
