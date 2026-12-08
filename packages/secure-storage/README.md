# `@elurjs/secure-storage`

Almacenamiento cifrado opcional para tokens y secretos respaldado por el SO (`ADR-0242`). Fail-closed si no existe backend seguro disponible.

## Instalación

```bash
bun add @elurjs/secure-storage
```

## API principal

- `createSecureStorage({ namespace? })` → `{ get, set, del, has, clear, info }`
- `getSecureItem(key, opts?)` / `setSecureItem(key, value, opts?)` / `deleteSecureItem(key, opts?)`
- `createMemorySecureStorage()` → implementación determinista para tests unitarios.

## Backends por plataforma

| Plataforma | Backend | Notas |
| --- | --- | --- |
| Android | `AndroidKeyStore` AES-256-GCM + `SharedPreferences` privado | Claves sin colisión (`len:ns:key`), `allowBackup="false"`, `KeyInfo` hardware real. |
| Windows | Credential Manager (`CredWriteW`/`CredReadW` DPAPI) | Claves hex-codificadas anti-wildcard; límite 2560 bytes por entrada. |
| Linux | Secret Service (`secret-tool` con atributos validados y `--`) | Fail-closed (`unavailable`) si no existe `secret-tool`. |
| Web | WebCrypto AES-256-GCM en memoria (CryptoKey no extractable) | Jamás escribe tokens en texto plano en `localStorage` (auto-registrado vía `index.web.ts`). |
