package com.jollibhauz.api.config;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.JwtException;
import jakarta.servlet.http.HttpServletRequest;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

@Service
public class SessionService {
    private static final String PRESENCE_ID = "jollibhauz.staffPresenceId";
    private static final String VERIFIED_SESSION = "jollibhauz.verifiedSession";
    private record VerifiedSession(String id, long expiresEpoch) {}
    private final JdbcTemplate jdbc;
    private final JwtService jwt;
    private final ConcurrentHashMap<String, Presence> staffPresence = new ConcurrentHashMap<>();

    public SessionService(JdbcTemplate jdbc, JwtService jwt) {
        this.jdbc = jdbc;
        this.jwt = jwt;
    }

    public record Account(long id, String username, String role, String email) {}
    private record Identity(Account account, String revision) {}
    private record Presence(long userId, Instant lastSeen) {}

    public String start(long userId) {
        Identity owner = identity(userId).stream().findFirst().orElseThrow(() ->
                new ResponseStatusException(HttpStatus.UNAUTHORIZED, "This account is no longer active."));
        Account account = owner.account();
        String sessionId = UUID.randomUUID().toString();
        String token = jwt.createToken(userId, account.username(), account.role(), owner.revision(), sessionId);
        if ("staff".equals(account.role())) staffPresence.put(sessionId, new Presence(userId, Instant.now()));
        return token;
    }

    private List<Identity> identity(long userId) {
        return jdbc.query("""
                SELECT u.user_id,u.username,r.name,u.email,
                       SHA2(JSON_ARRAY(u.role_id,r.name,u.email,u.password_hash,u.google_subject),256) AS revision
                FROM users u JOIN roles r ON r.role_id=u.role_id
                WHERE u.user_id=? AND u.status='active' AND r.name IN ('admin','staff','tenant')
                """, (rs, i) -> new Identity(new Account(rs.getLong(1), rs.getString(2), rs.getString(3), rs.getString(4)),
                        rs.getString("revision")), userId);
    }

    public Account authenticate(String token, HttpServletRequest request) {
        try {
            Claims claims = jwt.parse(token);
            Long userId = claims.get("userId", Long.class);
            if (userId == null || claims.getId() == null || claims.getExpiration() == null) return null;
            request.setAttribute(VERIFIED_SESSION,
                    new VerifiedSession(claims.getId(), claims.getExpiration().toInstant().getEpochSecond()));
            if (Boolean.TRUE.equals(jdbc.queryForObject(
                    "SELECT EXISTS(SELECT 1 FROM revoked_sessions WHERE session_id=?)",
                    Boolean.class, claims.getId()))) return null;
            Account account = identity(userId).stream()
                    .filter(owner -> owner.revision().equals(claims.get("revision", String.class)))
                    .map(owner -> owner.account()).findFirst().orElse(null);
            if (account != null && "staff".equals(account.role())) request.setAttribute(PRESENCE_ID, claims.getId());
            return account;
        } catch (JwtException | IllegalArgumentException e) {
            return null;
        }
    }

    public void markPresent(HttpServletRequest request) {
        if (request.getAttribute(PRESENCE_ID) instanceof String id
                && request.getAttribute(SessionAuthenticationFilter.USER_ID_ATTRIBUTE) instanceof Long userId) {
            staffPresence.put(id, new Presence(userId, Instant.now()));
        }
    }

    public void revoke(HttpServletRequest request) {
        if (request.getAttribute(VERIFIED_SESSION) instanceof VerifiedSession session) {
            jdbc.update("""
                    INSERT INTO revoked_sessions (session_id, expires_epoch) VALUES (?, ?)
                    ON DUPLICATE KEY UPDATE expires_epoch=expires_epoch
                    """, session.id(), session.expiresEpoch());
            staffPresence.remove(session.id());
        }
    }

    @Scheduled(fixedDelay = 3600000)
    public void removeExpiredRevocations() {
        jdbc.update("DELETE FROM revoked_sessions WHERE expires_epoch <= ?", Instant.now().getEpochSecond());
    }

    public boolean isPresent(long userId) {
        Instant cutoff = Instant.now().minusSeconds(60);
        return staffPresence.values().stream().anyMatch(p -> p.userId() == userId && !p.lastSeen().isBefore(cutoff));
    }

    @Scheduled(fixedDelay = 60000)
    public void removeOldPresence() {
        Instant cutoff = Instant.now().minusSeconds(60);
        staffPresence.values().removeIf(p -> p.lastSeen().isBefore(cutoff));
    }
}
