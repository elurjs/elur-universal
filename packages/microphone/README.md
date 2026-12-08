# `@elurjs/microphone`

Plugin nativo opcional de grabación de audio para **Elur Universal** (`Android`, `Web`, `Linux`, `Windows`), listo para uso programático o declarativo A2UI (`action.module`).

## Instalación

```bash
bun add @elurjs/microphone
```

Declara `"permissions": ["microphone"]` en `elur.app.json` para materializar `android.permission.RECORD_AUDIO` en `AndroidManifest.xml`.

## API principal

- `isMicrophoneAvailable()` → `Promise<boolean>`
- `startRecording({ sampleRate?, maxDurationMs? })` → `{ recording, startedAt?, uri? }`
- `stopRecording({ includeBase64?, maxBytes? })` → `RecordedAudio`
- `recordAudio({ durationMs?, sampleRate?, includeBase64?, maxBytes? })` → `RecordedAudio`
- `getMicrophoneStatus()` → `{ recording, durationMs, amplitude? }`
- `recordedAudioToElurFile(audio, fileName?)` → `ElurFile | null` (compatible con QuickJS-ng, Hermes y Web)
- `createMemoryMicrophoneDriver()` → driver determinista para tests.

## Soporte por plataforma

| Plataforma | Backend | Formato |
| --- | --- | --- |
| Android | `android.media.MediaRecorder` | MPEG-4 / AAC (`audio/mp4`) |
| Web | `navigator.mediaDevices.getUserMedia` + `MediaRecorder` | `audio/webm` (auto-registrado en `index.web.ts`) |
| Linux | `arecord` o `pw-record` (PipeWire) en hilo worker | `audio/wav` (`0600` en cache de usuario) |
| Windows | WinMM (`waveInGetNumDevs` + `mciSendStringW`, `start` + `stop`) | `audio/wav` (incluye `base64` acotado por `maxBytes`) |
