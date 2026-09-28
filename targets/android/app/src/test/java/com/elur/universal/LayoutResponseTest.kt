package com.elur.universal

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * R4.4 (ADR-0085) — el frame de layout host-initiated lleva id = -reqSeq. Una respuesta cuyo
 * seq quedó superado por un request más nuevo aplica geometría de contenido obsoleto → stale.
 */
class LayoutResponseTest {

    @Test
    fun staleResponseSupersededByNewerRequest() {
        // request #7 emitido, llega respuesta del #5 — descartar.
        assertTrue(isStaleLayoutResponse(frameId = -5, lastReqSeq = 7))
    }

    @Test
    fun latestResponseApplies() {
        assertFalse(isStaleLayoutResponse(frameId = -7, lastReqSeq = 7))
    }

    @Test
    fun responseNewerThanAnyRequestApplies() {
        // imposible en la práctica, pero nunca stale por construcción.
        assertFalse(isStaleLayoutResponse(frameId = -9, lastReqSeq = 7))
    }

    @Test
    fun hostInternalFramesAlwaysApply() {
        // seqs ≥1e6 = resize de viewport emitido sin request (elurYoga).
        assertFalse(isStaleLayoutResponse(frameId = -(1_000_003), lastReqSeq = 7))
    }

    @Test
    fun jsCommitsAreNotResponses() {
        assertFalse(isStaleLayoutResponse(frameId = 42, lastReqSeq = 7))
        assertFalse(isStaleLayoutResponse(frameId = 0, lastReqSeq = 7))
    }
}
