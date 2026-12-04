# ADR-0236 — Confidencialidad HPKE (RFC 9180), Agilidad PQC Híbrida (`ed25519+ml-dsa-65`) y Transparency Log (Merkle)

- **Estado**: Aceptado (2026-12-04)
- **Bloque**: Fase 4 — `S7` (`docs/PROPUESTA-SDUI-A2UI-ESTANDAR-IA.md`)
- **Alcance**: `src/sdui/securityAdvanced.ts`, `src/sdui/sign.ts`, `src/sdui/cryptoModule.ts`, `packages/sdui-server/src/hpke.ts`

## Contexto

Con Fases 1–3 cerradas, la capa SDUI/A2UI garantiza autenticidad, integridad en cadena, delegación UCAN y anti-rollback irrompible con Ed25519. Sin embargo, despliegues regulados (banca, salud, gobierno) exigen tres garantías opt-in adicionales:

1. **Confidencialidad extremo a extremo** cuando superficies con PII atraviesan relays, CDNs o colas multi-tenant.
2. **Agilidad criptográfica y firmas híbridas post-cuánticas** (`ed25519+ml-dsa-65`, FIPS 204) frente a amenazas *harvest-now, forge-later*.
3. **Trazabilidad forense verificable** (Transparency Log append-only con pruebas de inclusión Merkle).

## Decisión

1. **HPKE opt-in (`src/sdui/securityAdvanced.ts` + `packages/sdui-server/src/hpke.ts`)**:
   - Perfil `DHKEM-X25519-HKDF-SHA256/HKDF-SHA256/AES-256-GCM` y `ChaCha20Poly1305` con `HpkeSealedPayload` (`{ v: 1, suite, enc, aad, ct, kid }`).
   - AAD normativo con separación de dominio (`elur.hpke.aad.v1\0` + `jcsStringify({ aud, docId, surfaceId, seq })`), verificado fail-closed antes de descifrar.
   - Interfaz pluggable `HpkeProvider` (DOM-free en core; implementación real X25519+HKDF-SHA256+AES-256-GCM en `@elurjs/sdui-server` y comandos opcionales `hpkeSeal`/`hpkeOpen` en `cryptoModuleDef`).

2. **Agilidad criptográfica y firmas híbridas (`ed25519+ml-dsa-65`)**:
   - `SduiSig.alg` acepta `"ed25519"` y `"ed25519+ml-dsa-65"` con campos opcionales `pqcSig` y `pqcKey`.
   - En modo híbrido, `checkSigShape` y `verifyHybridSignature` exigen fail-closed que **ambas** firmas (Ed25519 clásico y ML-DSA-65) estén presentes y sean válidas.

3. **Transparency Log append-only (`createTransparencyLog`, `verifyMerkleProof`)**:
   - Árbol de Merkle con separación de dominio de nodos (`0x00` hojas `jcsStringify(entry)`, `0x01` nodos internos, estilo RFC 6962) contra ataques de segunda preimagen.
   - Genera pruebas de inclusión deterministas (`MerkleProof`) y checkpoints firmados con dominio `elur.audit.checkpoint.v1\0`.

## Consecuencias

- Todo en `src/sdui/` sigue 100 % DOM-free y ejecutable en QuickJS-ng / Hermes.
- Ambas capacidades (HPKE y PQC híbrido) son opt-in por superficie/política, evitando impacto en tamaño de frames públicos Ed25519.
