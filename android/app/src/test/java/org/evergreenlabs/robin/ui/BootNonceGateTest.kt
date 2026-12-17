package org.evergreenlabs.robin.ui

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BootNonceGateTest {

    @Test
    fun staleOnBootRejectedAfterCommitRetry() {
        val gate = BootNonceGate()
        assertTrue(gate.canAcceptRetry("nonce-old"))
        gate.commitRetry("nonce-old")

        // Late mtBoot from the old welcome page must not reveal the cover.
        assertFalse(gate.onBoot("nonce-old"))
    }

    @Test
    fun duplicateCanAcceptRetryRejectedAfterCommitRetry() {
        val gate = BootNonceGate()
        assertTrue(gate.canAcceptRetry("nonce-1"))
        gate.commitRetry("nonce-1")

        // Same nonce cannot trigger another retry.
        assertFalse(gate.canAcceptRetry("nonce-1"))
    }

    @Test
    fun declinedRetryClearsRejectWithoutPoisoningSubsequentBoot() {
        val gate = BootNonceGate()
        assertTrue(gate.canAcceptRetry("nonce-1"))
        // Simulate retry budget exhausted: clearReject without commitRetry.
        gate.clearReject()

        assertFalse(gate.rejectUntilFresh)
        assertTrue(gate.onBoot("nonce-1"))
    }

    @Test
    fun earlyOnBootRevealsOnceOnDocumentNonceMatches() {
        val gate = BootNonceGate()
        gate.commitRetry("nonce-old")
        val gen = gate.noteNavigationFinished()

        // New page posts ready before onPageCommitVisible/onPageFinished learns its nonce.
        assertFalse(gate.onBoot("nonce-new"))
        assertTrue(gate.onDocumentNonce(gen, "nonce-new"))
        assertFalse(gate.rejectUntilFresh)
    }

    @Test
    fun staleOnDocumentNonceFromOldFetchGenIgnored() {
        val gate = BootNonceGate()
        val oldGen = gate.noteNavigationFinished()
        gate.commitRetry("nonce-1")

        assertFalse(gate.onBoot("nonce-2"))
        // Old navigation callback arrives late with old fetchGen -> ignored.
        assertFalse(gate.onDocumentNonce(oldGen, "nonce-2"))
        assertTrue(gate.rejectUntilFresh)

        // Current generation learns nonce-2 -> reveals.
        val newGen = gate.noteNavigationFinished()
        assertTrue(gate.onDocumentNonce(newGen, "nonce-2"))
        assertFalse(gate.rejectUntilFresh)
    }
}
