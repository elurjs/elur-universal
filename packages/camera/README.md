# `@elurjs/camera`

Plugin nativo opcional de captura de fotografía y video para **Elur Universal** (`Android`, `Web`, `Linux` V4L2, `Windows`) compatible con uso programático y declarativo A2UI (`action.module`).

## Instalación

```bash
bun add @elurjs/camera
```

Declara `"permissions": ["camera"]` en `elur.app.json` para materializar `android.permission.CAMERA` en `AndroidManifest.xml`.

## API principal

- `isCameraAvailable()` → `{ available, hasFront?, hasBack? }`
- `capturePhoto({ facing?, quality?, maxDimension?, includeBase64? })` → `{ canceled, mimeType?, width?, height?, size?, uri?, base64?, dataUri? }`
- `captureVideo({ facing?, maxDurationSec?, includeBase64?, maxBytes? })` → `{ canceled, mimeType?, durationMs?, size?, uri?, base64? }`
- `capturedPhotoToElurFile(photo, fileName?)` → `ElurFile | null` (compatible con QuickJS-ng, Hermes y Web; listo para `ElurFormData`)
- `createMemoryCameraDriver()` → driver determinista para tests unitarios y SSR.

## Soporte por plataforma

| Plataforma | Foto | Video | Notas |
| --- | --- | --- | --- |
| Android | Sí (`MediaStore.ACTION_IMAGE_CAPTURE`) | Sí (`ACTION_VIDEO_CAPTURE`) | Pasa por `ElurPermissionGate` y `ElurActivityResultGate`. |
| Web | Sí (`getUserMedia` + canvas) | Sí (`MediaRecorder`) | Auto-registrado vía `index.web.ts`. |
| Linux | Sí (V4L2 `/dev/video*`, MJPEG/YUYV) | No (`unavailable`) | Captura en hilo worker + archivo `0600` en cache de usuario. |
| Windows | Pendiente WinRT (`unavailable`) | Pendiente WinRT (`unavailable`) | `isAvailable` devuelve `false` (fail-closed). |
