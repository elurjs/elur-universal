# `@elurjs/files`

Selector nativo opcional de archivos e imágenes para **Elur Universal** (`Android` SAF + cámara, `Web`, `Linux` `zenity`, `Windows` `GetOpenFileNameW`), listo para subir con `ElurFormData`.

## Instalación

```bash
bun add @elurjs/files
```

## API principal

- `pickFiles({ accept?, multiple?, source?, includeBase64?, maxBytes? })` → `{ canceled, files }`
- `pickImage({ multiple?, source?, includeBase64?, maxBytes? })` → `{ canceled, files }`
- `pickedFileToElurFile(file)` → `ElurFile` (decodificador Base64 puro JS compatible con QuickJS-ng y Hermes).
- `base64ToBytes(b64)` → `Uint8Array`.

## Soporte por plataforma

- **Android**: Storage Access Framework (`ACTION_OPEN_DOCUMENT`) sobre `ElurActivityResultGate` sin exigir `READ_EXTERNAL_STORAGE` (soporta `source: "camera"` vía `ACTION_IMAGE_CAPTURE` y lectura acotada por `maxBytes`).
- **Web**: `<input type="file">` (auto-registrado vía `index.web.ts`).
- **Linux**: `zenity --file-selection` en hilo worker.
- **Windows**: `GetOpenFileNameW` con `OFN_NOCHANGEDIR`.
