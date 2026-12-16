package com.jollibhauz.api.auth;

import static com.jollibhauz.api.auth.WebsiteProfileController.PROFILE_ACCOUNT_JOIN;

import com.jollibhauz.api.config.SessionAuthenticationFilter;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Locale;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mail.MailException;
import org.springframework.mail.MailAuthenticationException;
import org.springframework.mail.MailSendException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.mail.javamail.MimeMessageHelper;
import jakarta.mail.MessagingException;
import java.io.UnsupportedEncodingException;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/profile/password")
public class ProfilePasswordController {
    private static final Logger logger = LoggerFactory.getLogger(ProfilePasswordController.class);
    private static final long CODE_LIFETIME_MS = 60_000;
    private static final long RESEND_COOLDOWN_MS = 10_000;
    private static final java.util.regex.Pattern SMTP_REPLY_CODE =
            java.util.regex.Pattern.compile("(?<![0-9])[245][0-9]{2}(?![0-9])");
    public record CodeDelivery(String email) {}
    private record Challenge(String email, String codeHash, long issued, int attempts) {}
    public record Change(@NotBlank @Pattern(regexp="[0-9]{6}") String code,
                         @NotBlank @Size(min=8,max=72) String password,
                         @Size(max=72) String currentPassword) {}
    private final ConcurrentHashMap<Long, Challenge> pending = new ConcurrentHashMap<>();
    private final SecureRandom random = new SecureRandom();
    private final JdbcTemplate jdbc;
    private final PasswordEncoder encoder;
    private final ObjectProvider<JavaMailSender> senders;
    private final String from;

    public ProfilePasswordController(JdbcTemplate jdbc, PasswordEncoder encoder, ObjectProvider<JavaMailSender> senders,
            @Value("${app.mail.from}") String from) {
        this.jdbc = jdbc;
        this.encoder = encoder;
        this.senders = senders;
        this.from = from;
    }

    public record ProposedPassword(@NotBlank @Size(min=8,max=72) String password,
                                   @Size(max=72) String currentPassword) {}
    private record Account(String email, String hash, String role) {}

    private Account validateNewPassword(long id, String password, String currentPassword) {
        if (password.getBytes(StandardCharsets.UTF_8).length > 72)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Use a password of at most 72 bytes.");
        Account account = jdbc.query("SELECT u.email,u.password_hash,r.name FROM " + PROFILE_ACCOUNT_JOIN
                        + "WHERE u.user_id=? AND u.status='active'",
                (row,index) -> new Account(row.getString(1),row.getString(2),row.getString(3)), id)
                .stream().findFirst().orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN));
        if (("admin".equals(account.role()) || "staff".equals(account.role()))
                && (currentPassword == null || currentPassword.isBlank() || account.hash() == null
                || currentPassword.getBytes(StandardCharsets.UTF_8).length > 72
                || !encoder.matches(currentPassword, account.hash())))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Incorrect current password.");
        if (account.hash() != null && encoder.matches(password, account.hash()))
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Choose a password different from your current password.");
        return account;
    }

    @PostMapping("/code")
    public CodeDelivery sendCode(@RequestAttribute(SessionAuthenticationFilter.USER_ID_ATTRIBUTE) long id,
            @Valid @RequestBody ProposedPassword proposed) {
        String email = validateNewPassword(id, proposed.password(), proposed.currentPassword()).email();
        if (email == null || email.isBlank() || email.endsWith("@local.invalid"))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "A registered email address is required.");
        JavaMailSender sender = senders.getIfAvailable();
        if (sender == null || from.isBlank())
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Email delivery is not configured.");
        long now = System.currentTimeMillis();
        pending.entrySet().removeIf(entry -> now - entry.getValue().issued() >= CODE_LIFETIME_MS);
        String code = String.format(Locale.ROOT, "%06d", random.nextInt(1_000_000));
        var previous = new java.util.concurrent.atomic.AtomicReference<Challenge>();
        Challenge challenge = pending.compute(id, (key, old) -> {
            if (old != null && email.equalsIgnoreCase(old.email()) && now - old.issued() < RESEND_COOLDOWN_MS)
                throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Wait 10 seconds before requesting another code.");
            previous.set(old);
            return new Challenge(email, encoder.encode(code), now, 5);
        });
        try {
            var message = sender.createMimeMessage();
            var mail = new MimeMessageHelper(message, true, StandardCharsets.UTF_8.name());
            mail.setFrom(from, "Jolli Bhauz");
            mail.setTo(email);
            mail.setSubject("Jolli Bhauz password change code");
            StringBuilder digits = new StringBuilder();
            for (char digit : code.toCharArray()) {
                digits.append("<td style='background:#edf5f1;border:1px solid #c4d9cf;border-radius:8px;"
                        + "width:40px;height:52px;text-align:center;font:bold 32px monospace;color:#174638'>")
                        .append(digit).append("</td>");
            }
            mail.setText("Jolli Bhauz\nYour password change code is " + code + ". It expires in 1 minute.",
                    """
                    <div style="font:16px Arial,sans-serif;color:#193e32;padding:20px">
                      <h1 style="font-size:28px">Jolli Bhauz</h1>
                      <p>Use this code to confirm your password change.</p>
                      <p style="font-weight:bold;color:#174638">This code expires in 1 minute.</p>
                      <table role="presentation" cellspacing="4"><tr>%s</tr></table>
                    </div>
                    """.formatted(digits));
            sender.send(message);
            pending.replace(id, challenge, new Challenge(email, challenge.codeHash(), System.currentTimeMillis(), 5));
        } catch (MailAuthenticationException ex) {
            pending.compute(id, (key, current) -> current == challenge ? previous.get() : current);
            logger.warn("Password verification email failed: SMTP authentication rejected (account ID {}).", id);
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "The mail server rejected Jolli Bhauz's sign-in. Contact the administrator.");
        } catch (MessagingException | UnsupportedEncodingException | MailException ex) {
            pending.compute(id, (key, current) -> current == challenge ? previous.get() : current);
            logger.warn("Password verification email failed for account ID {} ({}).", id, mailFailureDetails(ex));
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "The mail server could not accept the verification email. Please try again.");
        }
        return new CodeDelivery(email);
    }

    private static String mailFailureDetails(Exception failure) {
        Throwable cause = failure;
        if (failure instanceof MailSendException sendFailure && !sendFailure.getFailedMessages().isEmpty()) {
            cause = sendFailure.getFailedMessages().values().iterator().next();
        }
        // Log only the SMTP status and exception type; server messages may contain email addresses.
        String type = cause.getClass().getSimpleName();
        for (int depth = 0; cause != null && depth < 8; depth++) {
            String message = cause.getMessage();
            if (message != null) {
                var reply = SMTP_REPLY_CODE.matcher(message);
                if (reply.find()) return type + ", SMTP status " + reply.group();
            }
            if (cause instanceof MessagingException messaging && messaging.getNextException() != null
                    && messaging.getNextException() != cause) {
                cause = messaging.getNextException();
            } else {
                cause = cause.getCause();
            }
            if (cause != null) type = cause.getClass().getSimpleName();
        }
        return type;
    }

    @PostMapping
    public void change(@RequestAttribute(SessionAuthenticationFilter.USER_ID_ATTRIBUTE) long id, @Valid @RequestBody Change change) {
        var failure = new java.util.concurrent.atomic.AtomicReference<>(
                new ResponseStatusException(HttpStatus.GONE, "Verification code expired or no longer active. Request a new code."));
        pending.computeIfPresent(id, (key, challenge) -> {
            if (System.currentTimeMillis() - challenge.issued() >= CODE_LIFETIME_MS) return null;
            if (challenge.attempts() == 0 || !encoder.matches(change.code(), challenge.codeHash())) {
                int remaining = Math.max(0, challenge.attempts() - 1);
                failure.set(remaining == 0
                        ? new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Too many incorrect attempts. Request a new code.")
                        : new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid verification code. Check the six digits and try again."));
                return new Challenge(challenge.email(), challenge.codeHash(), challenge.issued(), remaining);
            }
            Account account = validateNewPassword(id, change.password(), change.currentPassword());
            if (!challenge.email().equalsIgnoreCase(account.email())) {
                failure.set(new ResponseStatusException(HttpStatus.GONE, "Your email changed. Request a new code."));
                return null;
            }
            int updated = jdbc.update("UPDATE " + PROFILE_ACCOUNT_JOIN
                            + "SET u.password_hash=? WHERE u.user_id=? AND u.status='active' AND u.email=? AND u.password_hash <=> ?",
                    encoder.encode(change.password()), id, challenge.email(), account.hash());
            if (updated == 1) failure.set(null);
            return null;
        });
        if (failure.get() != null) throw failure.get();
    }
}
