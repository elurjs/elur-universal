package com.elur.universal

/**
 * ADR-0116: resolución de medida de hojas de texto — la matemática es pura y JVM-testeable;
 * el cálculo de `desired*` (PrecomputedTextCompat + StaticLayout) vive en ElurRenderer.
 * `wMode`/`hMode` usan los códigos de YGMeasureMode: 0=Unspecified, 1=Exactly, 2=AtMost.
 */
internal fun resolveMeasureSize(desired: Int, spec: Float, mode: Int): Int =
        when (mode) {
            1 -> spec.toInt().coerceAtLeast(0)
            2 -> minOf(desired, spec.toInt().coerceAtLeast(0))
            else -> desired
        }

internal fun packMeasuredSize(width: Int, height: Int): Long =
        (width.toLong() shl 32) or (height.toLong() and 0xffffffffL)
