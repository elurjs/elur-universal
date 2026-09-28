package com.elur.universal

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * R4.4 (ADR-0085) — el frame de layout host-initiated lleva id = -reqSeq. Las respuestas aplican en
 * orden FIFO y cada una lleva DELTAS por nodo que ningún frame posterior re-emite: descartar una
 * respuesta "superada" congela rects de por vida (bug observado: botones con width=0). Solo se
 * descarta un replay/fuera-de-orden (seq <= último aplicado) — defensa, no debería ocurrir.
 */
class LayoutResponseTest {

    @Test
    fun staleResponseReplayedSeq() {
        // resp #5 ya aplicada, llega de nuevo — replay, descartar.
        assertTrue(isStaleLayoutResponse(frameId = -5, lastAppliedSeq = 5))
    }

    @Test
    fun staleResponseOutOfOrder() {
        // resp #4 llega tras aplicar #7 — fuera de orden, descartar.
        assertTrue(isStaleLayoutResponse(frameId = -4, lastAppliedSeq = 7))
    }

    @Test
    fun supersededResponseStillApplies() {
        // resp #5 emitida antes que request #7 pero aplicando en orden:
        // lleva deltas que #7 no re-emite — NUNCA se descarta por supersede.
        assertFalse(isStaleLayoutResponse(frameId = -6, lastAppliedSeq = 5))
    }

    @Test
    fun hostInternalFramesAlwaysApply() {
        // seqs ≥1e6 = resize de viewport emitido sin request (elurYoga).
        assertFalse(isStaleLayoutResponse(frameId = -(1_000_003), lastAppliedSeq = 7))
    }

    @Test
    fun jsCommitsAreNotResponses() {
        assertFalse(isStaleLayoutResponse(frameId = 42, lastAppliedSeq = 7))
        assertFalse(isStaleLayoutResponse(frameId = 0, lastAppliedSeq = 7))
    }
}
