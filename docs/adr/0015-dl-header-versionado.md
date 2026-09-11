# ADR-0015 — Header versionado en el Display List binario (ABI v2)

**Estado**: Resuelto (v4.1, DL_ABI_VERSION 1→2)

## Contexto

El wire binario de ABI v1 (§6.7/A.5, validado en `PoC/binarySpikeApp.js`)
tiene header de 8 bytes: `frame(i32) + opCount(i32)`. Sin magic, sin
versión en el wire — la versión del ABI vive solo en el código.

Durante la implementación del encoder JS (P1-ENC) se introdujo por error
un header de 12B (`'E','L' + abiVersion + flags + frame + opCount`) sin
ADR. La corrección obligó a decidir formalmente: ¿volver al 8B congelado
o adoptar el header versionado como v2?

## Análisis

**Costo**: 4 bytes fijos por frame. Sobre el frame de render inicial de la
app de tareas (58 ops, ~600B) = 0,7% — ruido frente a la medición de PoC
(46% más pequeño que JSON).

**Riesgo que cubre**:
- *Corrupción/misuse*: un buffer arbitrario hoy pasa el header de v1 y se
  parsea como frame válido con valores absurdos — crash o vistas
  corruptas silenciosas. Con magic + `require` en el decoder, falla
  fuerte y temprano.
- *Version-skew*: hoy el JS va bundled en el APK (mismo binario, imposible
  desalinear). Pero si el framework soporta updates OTA del bundle JS
  (assets en `assets/` son actualizables sin recompilar), un encoder v3
  contra decoder v2 corrompería en silencio. El abiVersion en el wire
  convierte eso en error explícito.
- *Tooling*: un frame volcado a disco se identifica (`45 4C` = "EL") sin
  contexto.

**Contra**: ningún escenario de skew existe en producción hoy; la "regla
dura" del doc dice transporte reemplazable — esto lo es (solo cambia la
capa de serialización, no el contrato de ops).

## Decisión

Adoptar el header versionado como **ABI v2**:

```
u8 'E' (0x45) · u8 'L' (0x4C) · u8 abiVersion(=2) · u8 flags(0)
i32 frame · i32 opCount · ops[opCount]
```

El decoder valida magic y `abiVersion == DL_ABI_VERSION` con `require` —
error explícito, nunca parseo corrupto. Pre-producción es el momento más
barato: existe un solo decoder (Kotlin) y cero wire data persistido.

## Alternativas descartadas

- **Quedarse en v1 (8B)**: válido mientras JS+nativo viajen juntos —
  deja sin protección el escenario OTA y la detección de corrupción.
- **Versión en handshake al iniciar** (en vez de por frame): complica el
  contrato del bridge y no protege frames intermedios.
