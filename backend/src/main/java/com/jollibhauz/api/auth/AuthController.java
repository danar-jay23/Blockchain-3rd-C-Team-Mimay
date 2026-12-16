package com.jollibhauz.api.auth;

import com.jollibhauz.api.admin.AdminActivityLog;
import com.jollibhauz.api.config.SessionAuthenticationFilter;
import com.jollibhauz.api.config.SessionService;
import com.jollibhauz.api.config.RequestLimits;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.UUID;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import jakarta.validation.constraints.Pattern;
import java.util.Objects;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/auth")
public class AuthController {
    private final JdbcTemplate jdbc;
    private final PasswordEncoder passwordEncoder;
    private final SessionService sessions;
    private final RequestLimits limits;
    private final GoogleIdentityVerifier google;
    private final String dummyHash;
    private final AdminActivityLog activityLog;

    public AuthController(JdbcTemplate jdbc, PasswordEncoder passwordEncoder, SessionService sessions,
            AdminActivityLog activityLog, RequestLimits limits, GoogleIdentityVerifier google) {
        this.jdbc = jdbc;
        this.passwordEncoder = passwordEncoder;
        this.sessions = sessions;
        this.limits = limits;
        this.google = google;
        this.dummyHash = passwordEncoder.encode(UUID.randomUUID().toString());
        this.activityLog = activityLog;
    }

    public record LoginRequest(@NotBlank @Size(max = 254) String username,
                               @NotBlank @Size(max = 72) String password) {}
    public record RegisterRequest(@NotBlank @Size(max = 150) String fullName,
                                  @NotBlank @Size(min = 3, max = 50) @Pattern(regexp = "[A-Za-z0-9._-]+") String username,
                                  @jakarta.validation.constraints.Email @NotBlank @Size(max = 254) String email,
                                  @NotBlank @Size(min = 8, max = 72) String password) {}
    public record GoogleRequest(@NotBlank @Size(max = 10000) String credential) {}
    public record LoginResponse(String token, String username, String role) {}

    @PostMapping("/login")
    @Transactional
    public LoginResponse login(@Valid @RequestBody LoginRequest request) {
        String identifier = request.username().strip();
        if (!limits.loginAccountAllowed(identifier))
            throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Too many sign-in attempts. Try again later.");
        var users = jdbc.query("""
                SELECT u.user_id, u.username, u.password_hash, u.status, r.name AS role_name
                FROM users u JOIN roles r ON r.role_id = u.role_id
                WHERE u.username = ? OR u.email = ?
                LIMIT 2
                """, (rs, rowNum) -> new UserLogin(
                rs.getLong("user_id"), rs.getString("username"), rs.getString("password_hash"),
                rs.getString("status"), rs.getString("role_name")), identifier, identifier);

        UserLogin user = users.size() == 1 ? users.get(0) : null;
        String hash = user != null && user.passwordHash() != null ? user.passwordHash() : dummyHash;
        boolean valid = request.password().getBytes(StandardCharsets.UTF_8).length <= 72
                && passwordEncoder.matches(request.password(), hash);
        if (user == null)
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Username or email was not found.");
        if (user.passwordHash() == null || !"active".equals(user.status())) throw invalidCredentials();
        if (!valid)
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Incorrect password.");
        var current = jdbc.query("""
                SELECT u.username,r.name,u.email FROM users u JOIN roles r ON r.role_id=u.role_id
                WHERE u.user_id=? AND u.status='active' AND BINARY u.password_hash=BINARY ?
                AND r.name IN ('tenant','staff','admin') FOR UPDATE
                """, (rs, rowNum) -> new SessionService.Account(user.userId(), rs.getString(1), rs.getString(2), rs.getString(3)),
                user.userId(), hash);
        if (current.isEmpty()) throw invalidCredentials();
        var account = current.get(0);
        jdbc.update("UPDATE users SET last_login_at=CURRENT_TIMESTAMP WHERE user_id=?", account.id());
        recordWorkspaceSignIn(account.id(), account.role(), "");
        return openSession(account.id(), account.username(), account.role());
    }

    @PostMapping("/register")
    @Transactional
    public LoginResponse register(@Valid @RequestBody RegisterRequest request) {
        if (request.password().getBytes(StandardCharsets.UTF_8).length > 72)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Use a password of at most 72 bytes.");
        String username = request.username().strip();
        String email = request.email().strip().toLowerCase(Locale.ROOT);
        Integer duplicate = jdbc.queryForObject("SELECT COUNT(*) FROM users WHERE username=? OR email=?", Integer.class, username, email);
        if (duplicate != null && duplicate > 0) throw new ResponseStatusException(HttpStatus.CONFLICT, "Username or email is already registered.");
        return createWebsiteAccount(username, email, request.fullName().strip(),
                passwordEncoder.encode(request.password()), null);
    }

    @PostMapping("/google")
    @Transactional
    public LoginResponse googleLogin(@Valid @RequestBody GoogleRequest request) {
        var identity = google.verify(request.credential());
        String subject = identity.getSubject();
        String email = Objects.toString(identity.get("email"), "").strip().toLowerCase(Locale.ROOT);
        String domain = Objects.toString(identity.get("hd"), "");
        var found = jdbc.query("""
                SELECT u.user_id,u.username,u.status,r.name FROM users u JOIN roles r ON r.role_id=u.role_id
                WHERE u.google_subject=? FOR UPDATE
                """, (rs, n) -> new UserLogin(rs.getLong(1), rs.getString(2), null, rs.getString(3), rs.getString(4)), subject);
        if (!found.isEmpty()) {
            return googleSession(found.get(0));
        }
        if (!email.contains("@") || email.length() > 254 || (!email.endsWith("@gmail.com") && domain.isBlank())) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Use a Gmail or Google Workspace account, or register with a password.");
        }
        var matchingAccounts = jdbc.query("""
                SELECT u.user_id,u.username,u.status,r.name FROM users u JOIN roles r ON r.role_id=u.role_id
                WHERE u.email=? FOR UPDATE
                """, (rs, n) -> new UserLogin(rs.getLong(1), rs.getString(2), null, rs.getString(3), rs.getString(4)), email);
        if (!matchingAccounts.isEmpty()) {
            UserLogin user = matchingAccounts.get(0);
            if (!"active".equals(user.status())) throw invalidCredentials();
            int linked = jdbc.update("""
                    UPDATE users SET google_subject=?,email_verified=TRUE
                    WHERE user_id=? AND (google_subject IS NULL OR google_subject=?)
                    """, subject, user.userId(), subject);
            if (linked != 1) throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "This account is already linked to a different Google account.");
            return googleSession(user);
        }
        String name = Objects.toString(identity.get("name"), "").strip();
        String firstName = Objects.toString(identity.get("given_name"), "").strip();
        if (firstName.isBlank()) firstName = name.isBlank() ? email.substring(0, email.indexOf('@')) : name.split("\\s+", 2)[0];
        firstName = firstName.replaceAll("[^\\p{L}\\p{N}._-]", "");
        if (firstName.isBlank()) firstName = "GoogleUser";
        firstName = firstName.substring(0, firstName.offsetByCodePoints(0, Math.min(90, firstName.codePointCount(0, firstName.length()))));
        if (name.codePointCount(0, name.length()) > 150) name = name.substring(0, name.offsetByCodePoints(0, 150));
        return createWebsiteAccount(uniqueGoogleUsername(firstName), email, name.isBlank() ? firstName : name, null,
                subject);
    }

    private LoginResponse googleSession(UserLogin user) {
        if (!"active".equals(user.status())) throw invalidCredentials();
        jdbc.update("UPDATE users SET last_login_at=CURRENT_TIMESTAMP WHERE user_id=?", user.userId());
        recordWorkspaceSignIn(user.userId(), user.role(), " using Google");
        return openSession(user.userId(), user.username(), user.role());
    }

    @PostMapping("/logout")
    @Transactional
    public void logout(HttpServletRequest request, HttpServletResponse response) {
        Object id = request.getAttribute(SessionAuthenticationFilter.USER_ID_ATTRIBUTE);
        if (id instanceof Long userId && (request.isUserInRole("ADMIN") || request.isUserInRole("STAFF"))) {
            activityLog.record(userId, "signed_out", "Signed out", "account", userId, "Signed out of the workspace.");
        }
        sessions.revoke(request);
        response.setStatus(HttpServletResponse.SC_NO_CONTENT);
    }

    private LoginResponse openSession(long userId, String username, String role) {
        return new LoginResponse(sessions.start(userId), username, role);
    }

    private ResponseStatusException invalidCredentials() {
        return new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Sign-in failed. Check your credentials and try again.");
    }

    private LoginResponse createWebsiteAccount(String username, String email, String fullName, String passwordHash,
            String googleSubject) {
        long roleId = Objects.requireNonNull(
                jdbc.queryForObject("SELECT role_id FROM roles WHERE name='tenant'", Long.class),
                "Tenant role is missing");
        KeyHolder key = new GeneratedKeyHolder();
        try {
            jdbc.update(connection -> {
                var statement = connection.prepareStatement("""
                        INSERT INTO users (role_id,username,email,full_name,password_hash,google_subject,
                                           status,email_verified,last_login_at)
                        VALUES (?,?,?,?,?,?,'active',?,CURRENT_TIMESTAMP)
                        """, java.sql.Statement.RETURN_GENERATED_KEYS);
                statement.setLong(1, roleId);
                statement.setString(2, username);
                statement.setString(3, email);
                statement.setString(4, fullName);
                statement.setString(5, passwordHash);
                statement.setString(6, googleSubject);
                statement.setBoolean(7, googleSubject != null);
                return statement;
            }, key);
        } catch (DuplicateKeyException ex) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    googleSubject == null ? "Username or email is already registered."
                            : "A matching account may already exist. Sign in with your existing method.");
        }
        return openSession(generatedId(key), username, "tenant");
    }

    private void recordWorkspaceSignIn(long userId, String role, String methodSuffix) {
        if (!"admin".equals(role) && !"staff".equals(role)) return;
        String details = "staff".equals(role)
                ? "Signed in to the admin workspace as staff" + methodSuffix + "."
                : "Signed in to the admin workspace" + methodSuffix + ".";
        activityLog.record(userId, "signed_in", "Signed in", "account", userId, details);
    }

    private long generatedId(KeyHolder keyHolder) {
        Number key = keyHolder.getKey();
        if (key == null) throw new IllegalStateException("Database did not return a generated key");
        return key.longValue();
    }

    private String uniqueGoogleUsername(String firstName) {
        String candidate = firstName;
        int suffix = 2;
        while (true) {
            Integer count = jdbc.queryForObject("SELECT COUNT(*) FROM users WHERE username=?", Integer.class, candidate);
            if (count == null || count == 0) return candidate;
            String ending = Integer.toString(suffix++);
            candidate = firstName + ending;
        }
    }

    private record UserLogin(long userId, String username, String passwordHash, String status, String role) {}
}
