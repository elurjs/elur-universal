# ADR-0198 — CSPRNG host-backed para WinterTC (`crypto.getRandomValues`)

Fecha: 2026-11-13 · Estado: aceptado

## Contexto

`src/runtime/wintertc-globals.ts` instalaba `crypto.getRandomValues` con
un PRNG xorshift sembrado con `Date.now()` cuando el motor no traía
WebCrypto (QuickJS-ng/Hermes embebidos). Servía para `randomUUID` de
tests, pero no es una fuente criptográfica: tokens, PKCE, nonces y
claves derivadas de `getRandomValues` quedaban predecibles.

## Decisión

1. **Fuente primaria: host.** El host instala, antes de evaluar el
   bundle, el global síncrono `__elurRandom(len) → ArrayBuffer` (o
   TypedArray) respaldado por el CSPRNG del SO:
   - Linux: `/dev/urandom` (POSIX; Linux y Android API 24+).
   - Android: `/dev/urandom` (misma fuente que `SecureRandom`); el host
     puede sustituirlo por `SecureRandom` sin cambiar el contrato.
   - Web/Node: WebCrypto nativo (no se toca).
2. **Orden de resolución en JS:** `__elurRandom` → `crypto.getRandomValues`
   nativo (si no somos nosotros) → fallback inseguro **solo** con
   `__ELUR_ALLOW_INSECURE_RANDOM__ === true` (tests explícitos) →
   **throw fail-closed**. Nunca se devuelven bytes débiles en silencio.
3. **Código compartido:** `native/rand/elur_random.h` (header-only,
   POSIX) usado por el host Linux y los dos bridges Android (QuickJS y
   Hermes). La función JS se registra como `__elurRandom`.
4. **Contrato de host:** se añade a `HOST_OBLIGATIONS` de
   `hostAbi.ts`; un host que no lo instale conserva el resto de la
   sesión pero las APIs de random fallan cerradas.

## Alternativas descartadas

- **Mantener el PRNG con warning** — rechazado: un warning no protege
  tokens; el modo por defecto debe ser seguro.
- **`Math.random()`/`rand()`** — peor aún; no son CSPRNG.
- **Solo WebCrypto** — no existe en QuickJS/Hermes embebidos.
- **Un módulo async (`crypto.randomBytes`)** — `getRandomValues` es
  síncrono por contrato ECMA-429.

## Consecuencias

- `crypto.getRandomValues`/`randomUUID` requieren el global del host en
  embebidos; qjs CLI sin host debe instalar `__elurRandom` (los tests lo
  hacen con un generador determinista).
- Los hosts Android/Linux ya lo instalan; un host de terceros que no lo
  haga verá el error explícito `[elur] ... host sin fuente CSPRNG`.
- No cambia el wire ni `BRIDGE_ABI_VERSION`: es un global adicional y
  opcional; la obligación se documenta en el Apéndice I.

## Verificación

- `tests/parity/test-wintertc.js` instala `__elurRandom` y verifica
  `randomUUID` v4 + `getRandomValues`.
- `tests/unit/test-wintertc.test.ts` cubre el camino host y el nativo.
- Build Linux + `test:tck-linux`; compilación Kotlin/CMake Android en CI.
