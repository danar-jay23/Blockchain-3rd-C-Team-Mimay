package com.jollibhauz.api.auth;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Jwks;
import io.jsonwebtoken.security.RsaPublicJwk;
import java.security.PublicKey;
import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.server.ResponseStatusException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

@Component
final class GoogleIdentityVerifier {
    private static final Logger log = LoggerFactory.getLogger(GoogleIdentityVerifier.class);
    private final String clientId;
    private final RestClient http;
    private Map<String, PublicKey> keys = Map.of();
    private long refreshAt;
    private long retryAfter;
    private boolean keyServiceFailed;

    GoogleIdentityVerifier(@Value("${app.google.client-id:}") String clientId) {
        this.clientId = clientId.strip();
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(3000);
        factory.setReadTimeout(5000);
        http = RestClient.builder().requestFactory(factory).build();
    }

    Claims verify(String token) {
        if (clientId.isBlank()) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Google sign-in is unavailable.");
        final Claims claims;
        try {
            claims = Jwts.parser()
                    .keyLocator(header -> {
                        if (!Jwts.SIG.RS256.getId().equals(header.get("alg"))) return null;
                        return key(header.get("kid") instanceof String id ? id : null);
                    })
                    .requireAudience(clientId).build().parseSignedClaims(token).getPayload();
        } catch (ResponseStatusException ex) {
            throw ex;
        } catch (RuntimeException ex) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Google account could not be verified.");
        }
        if (!("https://accounts.google.com".equals(claims.getIssuer()) || "accounts.google.com".equals(claims.getIssuer()))
                || claims.getExpiration() == null || claims.getSubject() == null || claims.getSubject().isBlank()
                || (claims.getAudience().size() > 1 && !clientId.equals(claims.get("azp")))
                || !"true".equalsIgnoreCase(String.valueOf(claims.get("email_verified")))) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Google account could not be verified.");
        }
        return claims;
    }

    private synchronized PublicKey key(String keyId) {
        if (keyId == null || keyId.isBlank()) return null;
        long now = System.currentTimeMillis();
        boolean fresh = now < refreshAt;
        if (fresh && keys.containsKey(keyId)) return keys.get(keyId);
        if (now >= retryAfter) {
            retryAfter = now + Duration.ofSeconds(30).toMillis();
            try {
                String json = http.get().uri("https://www.googleapis.com/oauth2/v3/certs").retrieve().body(String.class);
                var next = new HashMap<String, PublicKey>();
                for (var jwk : Jwks.setParser().build().parse(Objects.requireNonNull(json)).getKeys()) {
                    if (jwk instanceof RsaPublicJwk rsa && rsa.getId() != null) next.put(rsa.getId(), rsa.toKey());
                }
                if (next.isEmpty()) throw new IllegalStateException("Google signing keys are unavailable");
                keys = Map.copyOf(next);
                refreshAt = now + Duration.ofMinutes(5).toMillis();
                keyServiceFailed = false;
                return keys.get(keyId);
            } catch (RuntimeException ex) {
                keyServiceFailed = true;
                log.warn("Google sign-in could not refresh signing keys ({})", ex.getClass().getSimpleName());
            }
        }
        if (keyServiceFailed) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "Google sign-in is temporarily unavailable. Try again in a minute.");
        }
        return null;
    }
}
