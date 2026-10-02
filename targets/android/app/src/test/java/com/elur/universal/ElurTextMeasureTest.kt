package com.elur.universal

import org.junit.Assert.assertEquals
import org.junit.Test

/** ADR-0116: contrato del resolver puro de medida de texto (modos YGMeasureMode). */
class ElurTextMeasureTest {

    @Test
    fun `exactly devuelve el spec ignorando desired`() {
        assertEquals(200, resolveMeasureSize(desired = 57, spec = 200f, mode = 1))
        assertEquals(0, resolveMeasureSize(desired = 57, spec = -3f, mode = 1))
    }

    @Test
    fun `atMost recorta desired a la spec`() {
        assertEquals(57, resolveMeasureSize(desired = 57, spec = 200f, mode = 2))
        assertEquals(200, resolveMeasureSize(desired = 500, spec = 200f, mode = 2))
        assertEquals(0, resolveMeasureSize(desired = 57, spec = -1f, mode = 2))
    }

    @Test
    fun `unspecified devuelve desired`() {
        assertEquals(57, resolveMeasureSize(desired = 57, spec = 0f, mode = 0))
        assertEquals(57, resolveMeasureSize(desired = 57, spec = 999f, mode = 0))
    }

    @Test
    fun `pack empaqueta w alto y h bajo con round-trip`() {
        val p = packMeasuredSize(320, 48)
        assertEquals(320, (p shr 32).toInt())
        assertEquals(48, (p and 0xffffffffL).toInt())
    }
}
