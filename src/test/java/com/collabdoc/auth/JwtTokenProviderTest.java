package com.collabdoc.auth;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import org.junit.jupiter.api.Test;

/**
 * Unit tests for signing and verification; no Spring context is needed.
 */
class JwtTokenProviderTest {

    private static final String SECRET = "jwt-token-provider-unit-test-secret-key-0123456789";

    private final JwtTokenProvider provider = new JwtTokenProvider(SECRET, 3600);

    @Test
    void generatedTokenParsesBackToUsername() {
        String token = provider.generateToken("alice");

        assertEquals("alice", provider.parseToken(token));
    }

    @Test
    void tamperedTokenIsRejected() {
        String token = provider.generateToken("alice");

        assertThrows(InvalidTokenException.class,
                () -> provider.parseToken(token + "tampered"));
    }

    @Test
    void expiredTokenIsRejected() throws InterruptedException {
        JwtTokenProvider shortLived = new JwtTokenProvider(SECRET, 0);
        String token = shortLived.generateToken("alice");
        // Allow the issued-at/expiration instant to pass.
        Thread.sleep(20);

        assertThrows(InvalidTokenException.class, () -> shortLived.parseToken(token));
    }

    @Test
    void tokenSignedWithAnotherSecretIsRejected() {
        JwtTokenProvider otherProvider =
                new JwtTokenProvider("a-completely-different-secret-0987654321", 3600);
        String foreignToken = otherProvider.generateToken("alice");

        assertThrows(InvalidTokenException.class, () -> provider.parseToken(foreignToken));
    }
}
