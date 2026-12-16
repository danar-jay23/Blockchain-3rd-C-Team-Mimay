package com.jollibhauz.api.publicsite;

import com.jollibhauz.api.admin.TenantDocumentStorage;
import com.jollibhauz.api.config.SessionAuthenticationFilter;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.sql.Statement;
import java.time.LocalDate;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestAttribute;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

@RestController
public class RoomApplicationController {
    private static final Map<String, String> RECEIVED = Map.of("message", "Your room application has been sent.");
    private final JdbcTemplate jdbc;
    private final TenantDocumentStorage documents;

    public RoomApplicationController(JdbcTemplate jdbc, TenantDocumentStorage documents) {
        this.jdbc = jdbc;
        this.documents = documents;
    }

    public record Application(
            @NotBlank @Pattern(regexp = "[0-9a-f]{32}") String requestId,
            @NotBlank @Size(max = 150) String fullName,
            @NotBlank @Email @Size(max = 254) String email,
            @Pattern(regexp = "[0-9]{0,11}") String phone,
            @Pattern(regexp = "male|female|") String gender,
            @Size(max = 500) String address,
            @Size(max = 150) String emergencyContactName,
            @Pattern(regexp = "[0-9]{0,11}") String emergencyContactPhone,
            @NotNull LocalDate startDate,
            LocalDate endDate,
            @NotNull @Size(max = 4) List<@NotBlank @Size(max = 120) String> documentNames) {}

    @PostMapping(value = {"/api/public/rooms/{roomId}/applications", "/api/profile/rooms/{roomId}/applications"},
            consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Map<String, String> apply(@PathVariable long roomId, @Valid @RequestPart("application") Application application,
            @RequestAttribute(value = SessionAuthenticationFilter.USER_ID_ATTRIBUTE, required = false) Long websiteUserId,
            @RequestPart(value = "documents", required = false) List<MultipartFile> documents) {
        if (alreadyReceived(application.requestId())) return RECEIVED;
        if (application.endDate() != null && application.endDate().isBefore(application.startDate())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Lease end date must be on or after the start date.");
        }

        List<MultipartFile> files = documents == null ? List.of() : documents;
        if (files.size() > 4 || files.size() != application.documentNames().size()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Provide a name for each document.");
        }
        if (files.stream().mapToLong(file -> file.getSize()).sum() > 20L * 1024 * 1024) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Documents must total 20 MB or less.");
        }

        Long existingTenantId = null;
        if (websiteUserId != null) {
            if (jdbc.queryForList("""
                    SELECT u.user_id FROM users u JOIN roles r ON r.role_id=u.role_id
                    WHERE u.user_id=? AND u.status='active' AND r.name='tenant' FOR UPDATE OF u
                    """, Long.class, websiteUserId).isEmpty()) {
                throw new ResponseStatusException(HttpStatus.FORBIDDEN, "This website account is inactive or unavailable.");
            }
            if (alreadyReceived(application.requestId())) return RECEIVED;
            existingTenantId = findReturningTenant(websiteUserId);
        }

        // Lock the room before reading availability so a competing application has already committed.
        if (jdbc.queryForList("SELECT room_id FROM rooms WHERE room_id=? FOR UPDATE", Long.class, roomId).isEmpty()
                || jdbc.queryForList("SELECT r.room_id " + PublicController.AVAILABLE_LISTINGS + " AND r.room_id=?",
                        Long.class, roomId).isEmpty()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This room is no longer available.");
        }

        if (existingTenantId == null && !jdbc.queryForList("""
                SELECT tp.tenant_id FROM tenant_profiles tp JOIN users u ON u.user_id=tp.user_id
                WHERE tp.is_deleted=FALSE AND (
                    LOWER(TRIM(COALESCE(tp.contact_email,u.email)))=?
                    OR (LOWER(TRIM(tp.full_name))=LOWER(?) AND tp.phone=?))
                LIMIT 1
                """, Long.class, application.email().strip().toLowerCase(Locale.ROOT),
                application.fullName().strip(), optional(application.phone())).isEmpty()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "Use your existing tenant account to apply, or contact the boarding house to link your profile.");
        }

        long tenantId;
        try {
            if (existingTenantId == null) {
                tenantId = createApplicant(roomId, application, websiteUserId);
            } else {
                tenantId = existingTenantId;
                jdbc.update("""
                        UPDATE tenant_profiles
                        SET full_name=?,contact_email=?,phone=COALESCE(?,phone),gender=COALESCE(?,gender),
                            address=COALESCE(?,address),emergency_contact_name=COALESCE(?,emergency_contact_name),
                            emergency_contact_phone=COALESCE(?,emergency_contact_phone),
                            requested_room_id=?,application_key=?,requested_start_date=?,requested_end_date=?,
                            tenant_status='pending',application_unread=TRUE
                        WHERE tenant_id=?
                        """, application.fullName().strip(), application.email().strip().toLowerCase(Locale.ROOT),
                        optional(application.phone()), optional(application.gender()), optional(application.address()),
                        optional(application.emergencyContactName()), optional(application.emergencyContactPhone()),
                        roomId, application.requestId(), application.startDate(), application.endDate(), tenantId);
            }
        } catch (DuplicateKeyException ex) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This application is already being submitted. Please try again.", ex);
        }
        for (int index = 0; index < files.size(); index++) {
            this.documents.store(tenantId, application.documentNames().get(index), files.get(index));
        }
        return RECEIVED;
    }

    private Long findReturningTenant(long websiteUserId) {
        var profiles = jdbc.queryForList("""
                SELECT tenant_id, tenant_status FROM tenant_profiles
                WHERE (website_user_id=? OR (website_user_id IS NULL AND user_id=?)) AND is_deleted=FALSE
                ORDER BY tenant_id DESC FOR UPDATE
                """, websiteUserId, websiteUserId);
        Long returningTenantId = null;
        for (var profile : profiles) {
            long tenantId = ((Number) profile.get("tenant_id")).longValue();
            if ("pending".equals(profile.get("tenant_status"))) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "You already have a pending room application.");
            }
            if (!jdbc.queryForList("""
                    SELECT lease_id FROM leases WHERE tenant_id=? AND lease_status='active'
                      AND is_deleted=FALSE LIMIT 1 FOR UPDATE
                    """, Long.class, tenantId).isEmpty()) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "You already have an active room lease.");
            }
            if (returningTenantId == null && List.of("active", "inactive").contains(profile.get("tenant_status"))) {
                returningTenantId = tenantId;
            }
        }
        return returningTenantId;
    }

    private long createApplicant(long roomId, Application application, Long websiteUserId) {
        var applicant = new GeneratedKeyHolder();
        jdbc.update(connection -> {
            var statement = connection.prepareStatement("""
                    INSERT INTO users (role_id,username,email,password_hash,status)
                    SELECT role_id,?,?,NULL,'inactive' FROM roles WHERE name='tenant'
                    """, Statement.RETURN_GENERATED_KEYS);
            String username = "applicant-" + UUID.randomUUID();
            statement.setString(1, username);
            statement.setString(2, username + "@local.invalid");
            return statement;
        }, applicant);

        var tenant = new GeneratedKeyHolder();
        jdbc.update(connection -> {
            var statement = connection.prepareStatement("""
                    INSERT INTO tenant_profiles (user_id,full_name,contact_email,phone,gender,address,
                        emergency_contact_name,emergency_contact_phone,requested_room_id,application_key,
                        requested_start_date,requested_end_date,website_user_id,tenant_status,application_unread)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',TRUE)
                    """, Statement.RETURN_GENERATED_KEYS);
            statement.setLong(1, generatedId(applicant));
            statement.setString(2, application.fullName().strip());
            statement.setString(3, application.email().strip().toLowerCase(Locale.ROOT));
            statement.setString(4, optional(application.phone()));
            statement.setString(5, optional(application.gender()));
            statement.setString(6, optional(application.address()));
            statement.setString(7, optional(application.emergencyContactName()));
            statement.setString(8, optional(application.emergencyContactPhone()));
            statement.setLong(9, roomId);
            statement.setString(10, application.requestId());
            statement.setObject(11, application.startDate());
            statement.setObject(12, application.endDate(), java.sql.Types.DATE);
            statement.setObject(13, websiteUserId, java.sql.Types.BIGINT);
            return statement;
        }, tenant);
        return generatedId(tenant);
    }

    private boolean alreadyReceived(String requestId) {
        return Boolean.TRUE.equals(jdbc.queryForObject(
                "SELECT EXISTS (SELECT 1 FROM tenant_profiles WHERE application_key=?)", Boolean.class, requestId));
    }

    private static long generatedId(GeneratedKeyHolder holder) {
        Number key = holder.getKey();
        if (key == null) throw new IllegalStateException("Database did not return the application record ID");
        return key.longValue();
    }

    private static String optional(String value) {
        return value == null || value.isBlank() ? null : value.strip();
    }
}
