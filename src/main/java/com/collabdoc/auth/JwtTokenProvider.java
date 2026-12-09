package com.collabdoc.auth;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.JwtException;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.Date;
import javax.crypto.SecretKey;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Issues and verifies HS256 JWTs.
 *
 * <p>The signing key is derived from the configured secret with SHA-256.  This
 * gives HS256 the 256-bit key it requires while keeping the configuration
 * value independent of its length.</p>
 */
@Component
public class JwtTokenProvider {

    private final SecretKey key;
    private final long ttlSeconds;

    public JwtTokenProvider(
            @Value("${collabdoc.jwt.secret}") String secret,
            @Value("${collabdoc.jwt.ttl-seconds:3600}") long ttlSeconds) {
        if (secret == null || secret.isBlank()) {
            throw new IllegalArgumentException("JWT secret must not be blank");
        }
        if (ttlSeconds < 0) {
            throw new IllegalArgumentException("JWT ttl-seconds must not be negative");
        }
        this.key = Keys.hmacShaKeyFor(sha256(secret));
        this.ttlSeconds = ttlSeconds;
    }

    /**
     * Creates a signed token whose subject is {@code username}.
     */
    public String generateToken(String username) {
        if (username == null || username.isBlank()) {
            throw new IllegalArgumentException("username must not be blank");
        }
        Instant issuedAt = Instant.now();
        return Jwts.builder()
                .subject(username)
                .issuedAt(Date.from(issuedAt))
                .expiration(Date.from(issuedAt.plusSeconds(ttlSeconds)))
                .signWith(key, Jwts.SIG.HS256)
                .compact();
    }

    /**
     * Verifies the signature and expiry of {@code token} and returns its
     * subject (the username).
     *
     * @throws InvalidTokenException when the token is malformed, tampered
     *         with, signed with another key, or expired
     */
    public String parseToken(String token) {
        if (token == null || token.isBlank()) {
            throw new InvalidTokenException("Token is missing");
        }
        try {
            Claims claims = Jwts.parser()
                    .verifyWith(key)
                    .build()
                    .parseSignedClaims(token)
                    .getPayload();
            String username = claims.getSubject();
            if (username == null || username.isBlank()) {
                throw new InvalidTokenException("Token has no subject");
            }
            return username;
        } catch (JwtException | IllegalArgumentException e) {
            throw new InvalidTokenException("Invalid or expired token", e);
        }
    }

    /**
     * @return the configured token lifetime in seconds
     */
    public long getTtlSeconds() {
        return ttlSeconds;
    }

    private static byte[] sha256(String secret) {
        try {
            return MessageDigest.getInstance("SHA-256")
                    .digest(secret.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is not available", e);
        }
    }
}
