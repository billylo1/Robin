package org.evergreenlabs.robin.xfilter

import java.nio.charset.StandardCharsets
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class XFilterBundleStoreTest {

    private fun generateKeyPair() =
        KeyPairGenerator.getInstance("EC").apply {
            initialize(ECGenParameterSpec("secp256r1"))
        }.generateKeyPair()

    private fun sign(version: String, minAppVersion: String, sha256: String, privateKey: java.security.PrivateKey): String {
        val signer = Signature.getInstance("SHA256withECDSA")
        signer.initSign(privateKey)
        signer.update(XFilterBundleStore.canonicalSigningPayload(version, minAppVersion, sha256))
        return Base64.getEncoder().encodeToString(signer.sign())
    }

    private fun sampleBundleBytes(version: String): ByteArray =
        """{"version":"$version","js":"window.__ROBIN_FILTER_INSTALLED__ = true;","css":"body{}"}"""
            .toByteArray(StandardCharsets.UTF_8)

    @Test
    fun verifiesValidP256SignatureAndRejectsTampering() {
        val kp = generateKeyPair()
        val pubSpki = Base64.getEncoder().encodeToString(kp.public.encoded)
        val sha256 = XFilterBundleStore.sha256Hex(sampleBundleBytes("2026.12.19.2"))
        val sig = sign("2026.12.19.2", "0.2.49", sha256, kp.private)

        assertTrue(XFilterBundleStore.verifySignature("2026.12.19.2", "0.2.49", sha256, sig, pubSpki))
        assertFalse(XFilterBundleStore.verifySignature("2026.12.19.3", "0.2.49", sha256, sig, pubSpki))
        assertFalse(XFilterBundleStore.verifySignature("2026.12.19.2", "0.2.50", sha256, sig, pubSpki))
        val badSha = if (sha256.startsWith("0")) "1" + sha256.substring(1) else "0" + sha256.substring(1)
        assertFalse(XFilterBundleStore.verifySignature("2026.12.19.2", "0.2.49", badSha, sig, pubSpki))
        assertFalse(XFilterBundleStore.verifySignature("2026.12.19.2", "0.2.49", sha256, "AAAA", pubSpki))
        assertFalse(
            XFilterBundleStore.verifySignature(
                "2026.12.19.2",
                "0.2.49",
                sha256,
                sig,
                XFilterBundleStore.PINNED_PUBLIC_KEY_SPKI_BASE64,
            ),
        )
    }

    @Test
    fun compareDotVersionsHandlesMultiDigitAndMixedLength() {
        assertEquals(1, XFilterBundleStore.compareDotVersions("2026.12.19.2", "2026.12.19.1"))
        assertEquals(-1, XFilterBundleStore.compareDotVersions("2026.12.19.1", "2026.12.19.2"))
        assertEquals(1, XFilterBundleStore.compareDotVersions("2026.12.19.10", "2026.12.19.2"))
        assertEquals(0, XFilterBundleStore.compareDotVersions("0.2.49", "0.2.49"))
        assertEquals(-1, XFilterBundleStore.compareDotVersions("0.2.9", "0.2.10"))
        assertEquals(0, XFilterBundleStore.compareDotVersions("1.0", "1.0.0"))
        assertEquals(1, XFilterBundleStore.compareDotVersions("0.3", "0.2.99"))
    }

    @Test
    fun allowedBundleUrlEnforcesStrictPrefixAndFilename() {
        assertTrue(XFilterBundleStore.isAllowedBundleUrl("https://robin-evergreen.web.app/x-filter/2026.12.19.1.json"))
        assertFalse(XFilterBundleStore.isAllowedBundleUrl("http://robin-evergreen.web.app/x-filter/2026.12.19.1.json"))
        assertFalse(XFilterBundleStore.isAllowedBundleUrl("https://evil.example/x-filter/2026.12.19.1.json"))
        assertFalse(XFilterBundleStore.isAllowedBundleUrl("https://robin-evergreen.web.app/x-filter/../secret.json"))
        assertFalse(XFilterBundleStore.isAllowedBundleUrl("https://robin-evergreen.web.app/x-filter/sub/a.json"))
        assertFalse(XFilterBundleStore.isAllowedBundleUrl("https://robin-evergreen.web.app/x-filter/a.json?x=1"))
        assertFalse(XFilterBundleStore.isAllowedBundleUrl("https://robin-evergreen.web.app/x-filter/a.json#frag"))
        assertFalse(XFilterBundleStore.isAllowedBundleUrl("https://robin-evergreen.web.app/x-filter/a.js"))
    }

    @Test
    fun activationDecisionCoversPrecedenceKillSwitchMinAppVersionAndQuarantine() {
        val kp = generateKeyPair()
        val pubSpki = Base64.getEncoder().encodeToString(kp.public.encoded)
        val version = "2026.12.19.2"
        val bytes = sampleBundleBytes(version)
        val sha256 = XFilterBundleStore.sha256Hex(bytes)
        val sig = sign(version, "0.2.49", sha256, kp.private)
        val meta = XFilterBundleManifest(
            version = version,
            minAppVersion = "0.2.49",
            url = "https://robin-evergreen.web.app/x-filter/$version.json",
            sha256 = sha256,
            sig = sig,
            killSwitch = false,
        )

        // Happy path: newer verified OTA wins
        assertEquals(
            XFilterActivationDecision.USE_OTA,
            XFilterBundleStore.evaluateActivationDecision(
                killSwitch = false,
                meta = meta,
                bundleBytes = bytes,
                bundledVersion = "2026.12.19.1",
                appVersion = "0.2.49",
                quarantinedVersions = emptySet(),
                publicKeySpkiBase64 = pubSpki,
            ),
        )

        // Kill switch wins over valid OTA
        assertEquals(
            XFilterActivationDecision.USE_BUNDLED_KILL_SWITCH,
            XFilterBundleStore.evaluateActivationDecision(
                killSwitch = true,
                meta = meta,
                bundleBytes = bytes,
                bundledVersion = "2026.12.19.1",
                appVersion = "0.2.49",
                quarantinedVersions = emptySet(),
                publicKeySpkiBase64 = pubSpki,
            ),
        )

        // App upgrade with equal/newer bundled version supersedes OTA
        assertEquals(
            XFilterActivationDecision.USE_BUNDLED_SUPERSEDED,
            XFilterBundleStore.evaluateActivationDecision(
                killSwitch = false,
                meta = meta,
                bundleBytes = bytes,
                bundledVersion = "2026.12.19.2",
                appVersion = "0.2.50",
                quarantinedVersions = emptySet(),
                publicKeySpkiBase64 = pubSpki,
            ),
        )

        // Quarantined version falls back to bundled
        assertEquals(
            XFilterActivationDecision.USE_BUNDLED_QUARANTINED,
            XFilterBundleStore.evaluateActivationDecision(
                killSwitch = false,
                meta = meta,
                bundleBytes = bytes,
                bundledVersion = "2026.12.19.1",
                appVersion = "0.2.49",
                quarantinedVersions = setOf(version),
                publicKeySpkiBase64 = pubSpki,
            ),
        )

        // Older app fails minAppVersion gate
        assertEquals(
            XFilterActivationDecision.USE_BUNDLED_APP_TOO_OLD,
            XFilterBundleStore.evaluateActivationDecision(
                killSwitch = false,
                meta = meta,
                bundleBytes = bytes,
                bundledVersion = "2026.12.19.1",
                appVersion = "0.2.48",
                quarantinedVersions = emptySet(),
                publicKeySpkiBase64 = pubSpki,
            ),
        )

        // Tampered bytes fail SHA-256 verification
        val tamperedBytes = sampleBundleBytes(version) + " ".toByteArray(StandardCharsets.UTF_8)
        assertEquals(
            XFilterActivationDecision.USE_BUNDLED_UNVERIFIED,
            XFilterBundleStore.evaluateActivationDecision(
                killSwitch = false,
                meta = meta,
                bundleBytes = tamperedBytes,
                bundledVersion = "2026.12.19.1",
                appVersion = "0.2.49",
                quarantinedVersions = emptySet(),
                publicKeySpkiBase64 = pubSpki,
            ),
        )
    }
}
