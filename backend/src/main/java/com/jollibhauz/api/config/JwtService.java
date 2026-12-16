package com.jollibhauz.api.config;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Date;
import javax.crypto.SecretKey;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

@Service
public class JwtService {
    private final SecretKey key;
    private final long expirationMinutes;

    public JwtService(@Value("${app.jwt.secret}") String secret,
                      @Value("${app.jwt.expiration-minutes}") long expirationMinutes) {
        if (secret == null || secret.getBytes(StandardCharsets.UTF_8).length < 32) {
            throw new IllegalStateException("JWT_SECRET must be configured with at least 32 UTF-8 bytes. Generate a random secret and set it in the backend environment.");
        }
        if (expirationMinutes < 1 || expirationMinutes > 1440) {
            throw new IllegalStateException("JWT_EXPIRATION_MINUTES must be between 1 and 1440.");
        }
        this.key = Keys.hmacShaKeyFor(secret.getBytes(StandardCharsets.UTF_8));
        this.expirationMinutes = expirationMinutes;
    }

    public String createToken(long userId, String username, String role, String revision, String sessionId) {
        Instant now = Instant.now();
        return Jwts.builder().issuer("jollibhauz-api").subject(username).claim("userId", userId).claim("role", role)
                .id(sessionId).claim("revision", revision)
                .issuedAt(Date.from(now)).expiration(Date.from(now.plusSeconds(expirationMinutes * 60)))
                .signWith(key).compact();
    }

    public Claims parse(String token) {
        return Jwts.parser().verifyWith(key).requireIssuer("jollibhauz-api").build().parseSignedClaims(token).getPayload();
    }
}
