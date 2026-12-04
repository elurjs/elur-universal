# ADR-0228 — Separación Control Plane / Data Plane, Anti-Rollback Irrompible (`SignedEpochReset` + `kvEpochSeqStore`) y Seguridad del Canal Cliente→Agente (PoP, WYSIWYS y Frontera Anti Prompt Injection)

Fecha: 2026-12-04 · Estado: aceptado

## Contexto

La auditoría de seguridad sobre `cli/sdui.mjs` y `cli/create-app.mjs` (propuesta `docs/PROPUESTA-SDUI-A2UI-ESTANDAR-IA.md` §2 B1, B2, B5 y §4 S2, S5, S6) expuso tres vectores críticos en el flujo por defecto:

1. **Oráculo de auto-firma abierto en `/publish` (B2)**: el gateway cargaba `keys/app.key` y firmaba automáticamente cualquier JSON sin firma que llegase a `POST /publish` (además de escuchar en todas las interfaces con CORS `*`).
2. **Rollback trivial por metadatos sin firma (B1)**: el shell generado por `elur create --template sdui` usaba `createMemorySeqStore()` y reiniciaba `seqStore` al recibir `ev.reset === true` o un cambio en `ev.epoch`, ambos fuera de la firma Ed25519.
3. **Canal de retorno `/action` sin autenticar ni aislar entradas (B5)**: cualquier cliente podía inyectar acciones falsas en `POST /action`, sin prueba de qué UI vio el usuario ni separación estructural entre metadatos de sistema y texto libre del usuario (vector de Prompt Injection indirecto hacia el LLM).

## Decisión

1. **Separación Control Plane / Data Plane, interfaz `SduiSigner` y Auth RFC 9421 (`src/sdui/signer.ts`, `cli/sdui.mjs`)**:
   - El gateway deshabilita la auto-firma por defecto y enlaza en `127.0.0.1` (`--host`). `--dev-autosign` queda restringido estrictamente a loopback en desarrollo y falla cerrado fuera de loopback o con `NODE_ENV=production` / `ELUR_ENV=prod`.
   - `--data-plane-only` desactiva `/publish`, `/actions` y `/admin/*` en nodos de borde.
   - El Control Plane (`/publish`, `/actions`, `/admin/keyset`, `/admin/epoch-reset`) exige autenticación cuando se expone fuera de loopback o en producción: soporta **RFC 9421 HTTP Message Signatures con Ed25519** (`--publish-pubkey`, `signRfc9421Request`/`verifyRfc9421Request`) y Bearer token en tiempo constante (`--auth-token`).
   - CORS por lista explícita (`--cors-origin`); sin wildcard `*` fuera de loopback o en producción.
   - `SduiSigner` desacopla la emisión de firmas de PEM en disco (KMS/HSM/Vault/efímero).
   - `elur create --template sdui` elimina `--key keys/app.key` del script `gateway` (solo el emisor MCP posee la clave privada).
2. **Anti-Rollback Irrompible (`src/sdui/epochReset.ts`, `src/sdui/seqStore.ts`, `cli/sdui.mjs`, `cli/create-app.mjs`)**:
   - Se introduce `SignedEpochReset` (`elur.epoch.reset.v1\0`) firmado exclusivamente por Root/Admin Key con `epochSeq` estrictamente monótono (`sdui.epoch.rollback`), `aud` y `scope`, verificable mediante `verifySignedEpochReset` / `applySignedEpochReset`, más el subcomando `elur sdui reset-epoch` y la ruta `POST /admin/epoch-reset`.
   - `kvEpochSeqStore` persiste `(epochSeq, seq, lastFrameHash)` atómicamente en una sola clave durable y pasa a ser el almacén por defecto en `elur create --template sdui`.
   - Se elimina del shell generado el reinicio de `seqStore` por `ev.reset`/`ev.epoch` no firmados.
3. **Seguridad del Canal de Retorno: PoP, WYSIWYS y Frontera Anti Prompt Injection (`src/sdui/actionAuth.ts`, `src/sdui/cryptoModule.ts`, hosts nativos)**:
   - Se amplía `cryptoModuleDef` y los hosts nativos (Android `ElurCryptoModule.kt`, Linux `elur_crypto_module.cpp`, Windows `elur_crypto_module_win.cpp`) con `generateKeyPair` y `sign` (`moduleDeviceSigner`) más respaldo WebCrypto Ed25519 en web.
   - `SignedClientAction` (`elur.action.v1\0`) firma con Proof-of-Possession `{ sessionId, surfaceId, frameHash, actionSeq, nonce, ts, kind, payload, untrustedInputPaths }`. `verifySignedAction` valida PoP, ventana temporal (`sdui.action.expired`), anti-replay (`actionSeq` + `nonce`, `sdui.action.replay`) y prueba WYSIWYS (`frameHash` emitido al cliente, `sdui.action.wysiwys`).
   - `isolateUntrustedActionData` separa estructuralmente `verifiedContext` de `untrustedUserData` (JSON Pointers de `untrustedInputPaths`) antes de entregar la acción al agente LLM.

## Consecuencias

- El Data Plane nunca necesita acceso a llaves privadas; comprometer un gateway público no permite forjar UI.
- Un atacante MitM ya no puede forzar rollback enviando `reset: true` o cambiando `epoch`.
- Las acciones de usuario viajan vinculadas criptográficamente a sesión, dispositivo y estado visual exacto (WYSIWYS), con aislamiento estructural contra Prompt Injection indirecto.
