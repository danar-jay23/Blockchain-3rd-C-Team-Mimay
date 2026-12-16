package com.jollibhauz.api.auth;

import com.jollibhauz.api.config.SessionAuthenticationFilter;
import com.jollibhauz.api.config.UploadValidation;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.springframework.security.crypto.password.PasswordEncoder;
import java.util.Locale;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestAttribute;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/profile")
public class WebsiteProfileController {
    private static final int MAX_PHOTO_BYTES = 5 * 1024 * 1024;
    private static final String ACTIVE_WEBSITE_USER = """
            FROM users u JOIN roles r ON r.role_id=u.role_id
            WHERE u.user_id=? AND u.status='active' AND r.name IN ('tenant','staff','admin')
            """;

    static final String PROFILE_ACCOUNT_JOIN = """
                users u JOIN roles r ON r.role_id=u.role_id
                LEFT JOIN tenant_profiles tp ON tp.tenant_id=(
                    SELECT t.tenant_id FROM tenant_profiles t WHERE COALESCE(t.website_user_id,t.user_id)=u.user_id
                    AND t.is_deleted=FALSE ORDER BY (t.tenant_status='active') DESC,t.tenant_id DESC LIMIT 1)
            """;
    static final String CONTACT_EMAIL = "CASE WHEN r.name='tenant' THEN COALESCE(u.profile_email,tp.contact_email,u.email) ELSE u.email END";

    private final JdbcTemplate jdbc;

    private final PasswordEncoder passwords;

    public WebsiteProfileController(JdbcTemplate jdbc, PasswordEncoder passwords) {
        this.jdbc = jdbc;
        this.passwords = passwords;
    }

    public record Profile(String username, String fullName, String email, String phone, String gender, String address, boolean hasPhoto) {}

    public record ProfileInput(
            @NotBlank @Size(min = 3, max = 100) @Pattern(regexp = "[A-Za-z0-9._-]+") String username,
            @NotBlank @Size(max = 150) String fullName,
            @NotBlank @Email @Size(max = 254) String email,
            @Pattern(regexp = "[0-9]{0,11}") String phone,
            @Pattern(regexp = "male|female|") String gender,
            @Size(max = 500) String address,
            boolean removePhoto) {}

    public record WorkspaceProfile(@NotBlank @Size(max=100) String username, @NotBlank @Email @Size(max=254) String email,
            boolean hasPhoto) {}

    public record WorkspaceUpdate(@NotBlank @Size(max=100) String username, @NotBlank @Email @Size(max=254) String email,
            @Size(max=72) String currentPassword, boolean removePhoto) {}

    @GetMapping("/workspace")
    public WorkspaceProfile workspaceProfile(@RequestAttribute(SessionAuthenticationFilter.USER_ID_ATTRIBUTE) long userId) {
        return jdbc.query("SELECT u.username,u.email,u.profile_photo_type IS NOT NULL " + ACTIVE_WEBSITE_USER + " AND r.name IN ('admin','staff')",
                (row, index) -> new WorkspaceProfile(row.getString(1), row.getString(2), row.getBoolean(3)), userId)
                .stream().findFirst().orElseThrow(WebsiteProfileController::inactiveAccount);
    }

    @PutMapping(value = "/workspace", consumes = MediaType.APPLICATION_JSON_VALUE)
    @Transactional
    public WorkspaceProfile saveWorkspaceProfile(@RequestAttribute(SessionAuthenticationFilter.USER_ID_ATTRIBUTE) long userId,
            @Valid @org.springframework.web.bind.annotation.RequestBody WorkspaceUpdate input) {
        return updateWorkspaceProfile(userId, input, null);
    }

    @PutMapping(value = "/workspace", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional
    public WorkspaceProfile saveWorkspaceProfileWithPhoto(@RequestAttribute(SessionAuthenticationFilter.USER_ID_ATTRIBUTE) long userId,
            @Valid @RequestPart("profile") WorkspaceUpdate input,
            @RequestPart(value = "photo", required = false) MultipartFile photo) {
        return updateWorkspaceProfile(userId, input, photo);
    }

    private WorkspaceProfile updateWorkspaceProfile(long userId, WorkspaceUpdate input, MultipartFile photo) {
        byte[] contents = null;
        String mime = null;
        if (photo != null) {
            if (input.removePhoto() || photo.isEmpty() || photo.getSize() > MAX_PHOTO_BYTES)
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose one profile photo up to 5 MB.");
            try {
                mime = UploadValidation.imageMimeType(photo);
                if (mime == null)
                    throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose a JPG, PNG, or WebP image.");
                contents = photo.getBytes();
            } catch (IOException error) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Could not read the profile photo.", error);
            }
        }
        boolean changePhoto = photo != null || input.removePhoto();
        String username = input.username().strip();
        String email = input.email().strip().toLowerCase(Locale.ROOT);
        var account = jdbc.query("""
                SELECT u.email,u.password_hash FROM users u JOIN roles r ON r.role_id=u.role_id
                WHERE u.user_id=? AND u.status='active' AND r.name IN ('admin','staff') FOR UPDATE
                """, (row, index) -> new String[] {row.getString(1), row.getString(2)}, userId)
                .stream().findFirst().orElseThrow(WebsiteProfileController::inactiveAccount);
        if (!email.equals(account[0]) && (input.currentPassword() == null || account[1] == null
                || input.currentPassword().getBytes(StandardCharsets.UTF_8).length > 72
                || !passwords.matches(input.currentPassword(), account[1]))) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Enter your current password to change your workspace email.");
        }
        if (jdbc.queryForList("SELECT user_id FROM users WHERE user_id<>? AND (username IN (?,?) OR email IN (?,?)) FOR UPDATE",
                Long.class, userId, username, email, username, email).size() > 0)
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Username or email is already in use.");
        try {
            jdbc.update("""
                    UPDATE users u JOIN roles r ON r.role_id=u.role_id
                    SET u.username=?,u.email=?,u.profile_photo=IF(?,?,u.profile_photo),
                        u.profile_photo_type=IF(?,?,u.profile_photo_type),
                        u.profile_photo_revision=u.profile_photo_revision+?
                    WHERE u.user_id=? AND u.status='active' AND r.name IN ('admin','staff')
                    """, username, email, changePhoto, contents, changePhoto, mime,
                    changePhoto ? 1 : 0, userId);
        } catch (org.springframework.dao.DuplicateKeyException ex) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Username or email is already in use.");
        }
        return workspaceProfile(userId);
    }

    @GetMapping
    public Profile profile(@RequestAttribute(SessionAuthenticationFilter.USER_ID_ATTRIBUTE) long userId) {
        return jdbc.query("""
                SELECT u.username, CASE WHEN u.profile_email IS NOT NULL THEN u.full_name ELSE COALESCE(tp.full_name,u.full_name) END AS fullName,
                    CASE WHEN (%s) NOT LIKE '%%@local.invalid' THEN (%s) END AS email,
                    IF(u.profile_email IS NULL,tp.phone,u.profile_phone) AS phone,
                    CASE WHEN tp.tenant_id IS NULL THEN u.profile_gender ELSE tp.gender END AS gender,
                    IF(u.profile_email IS NULL,tp.address,u.profile_address) AS address,u.profile_photo_type IS NOT NULL AS hasPhoto
                """.formatted(CONTACT_EMAIL, CONTACT_EMAIL) + " FROM " + PROFILE_ACCOUNT_JOIN + """
                WHERE u.user_id=? AND u.status='active' AND r.name='tenant'
                """,
                (row, index) -> new Profile(row.getString("username"), row.getString("fullName"), row.getString("email"),
                        row.getString("phone"), row.getString("gender"), row.getString("address"), row.getBoolean("hasPhoto")), userId)
                .stream().findFirst().orElseThrow(WebsiteProfileController::inactiveAccount);
    }

    @PutMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional
    public Profile save(@RequestAttribute(SessionAuthenticationFilter.USER_ID_ATTRIBUTE) long userId,
            @Valid @RequestPart("profile") ProfileInput profile,
            @RequestPart(value = "photo", required = false) MultipartFile photo) {
        byte[] contents = null;
        String mime = null;
        if (photo != null) {
            if (profile.removePhoto() || photo.isEmpty() || photo.getSize() > MAX_PHOTO_BYTES) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose one profile photo up to 5 MB.");
            }
            try {
                mime = UploadValidation.imageMimeType(photo);
                if (mime == null) {
                    throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose a JPG, PNG, or WebP image.");
                }
                contents = photo.getBytes();
            } catch (IOException error) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Could not read the profile photo.", error);
            }
        }
        boolean changePhoto = photo != null || profile.removePhoto();
        String username = profile.username().strip();
        if (!jdbc.queryForList("SELECT user_id FROM users WHERE username=? AND user_id<>? FOR UPDATE",
                Long.class, username, userId).isEmpty())
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Username is already in use.");
        try {
            jdbc.update("""
                UPDATE users u JOIN roles r ON r.role_id=u.role_id
                SET u.username=?,u.full_name=?,u.profile_email=?,u.profile_phone=?,u.profile_address=?,
                    u.profile_gender=IF(?,?,u.profile_gender),
                    u.profile_photo=IF(?,?,u.profile_photo),u.profile_photo_type=IF(?,?,u.profile_photo_type),
                    u.profile_photo_revision=u.profile_photo_revision+?
                WHERE u.user_id=? AND u.status='active' AND r.name='tenant'
                """, username, profile.fullName().strip(), profile.email().strip().toLowerCase(Locale.ROOT),
                    optional(profile.phone()), optional(profile.address()), profile.gender() != null, optional(profile.gender()),
                    changePhoto, contents, changePhoto, mime,
                    changePhoto ? 1 : 0, userId);
        } catch (org.springframework.dao.DuplicateKeyException ex) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Username is already in use.");
        }
        jdbc.update("""
                UPDATE tenant_profiles tp JOIN users u ON u.user_id=COALESCE(tp.website_user_id,tp.user_id)
                JOIN roles r ON r.role_id=u.role_id SET tp.full_name=u.full_name,tp.contact_email=u.profile_email,
                    tp.phone=u.profile_phone,tp.address=u.profile_address,tp.gender=IF(?,u.profile_gender,tp.gender)
                WHERE u.user_id=? AND r.name='tenant' AND u.status='active' AND tp.is_deleted=FALSE
                """, profile.gender() != null, userId);
        return profile(userId);
    }

    @GetMapping("/session")
    public ResponseEntity<Void> session() { return ResponseEntity.noContent().build(); }

    @GetMapping("/photo")
    public ResponseEntity<byte[]> photo(@RequestAttribute(SessionAuthenticationFilter.USER_ID_ATTRIBUTE) long userId) {
        return jdbc.query("""
                SELECT u.profile_photo,u.profile_photo_type
                """ + ACTIVE_WEBSITE_USER, row -> {
            if (!row.next()) throw inactiveAccount();
            byte[] contents = row.getBytes("profile_photo");
            String mime = row.getString("profile_photo_type");
            if (contents == null || mime == null) {
                throw new ResponseStatusException(HttpStatus.NOT_FOUND, "No profile photo.");
            }
            return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                    .contentType(MediaType.parseMediaType(mime))
                    .header("X-Content-Type-Options", "nosniff").body(contents);
        }, userId);
    }

    private static ResponseStatusException inactiveAccount() {
        return new ResponseStatusException(HttpStatus.FORBIDDEN, "This website account is inactive or unavailable.");
    }

    private static String optional(String value) {
        return value == null || value.isBlank() ? null : value.strip();
    }
}
