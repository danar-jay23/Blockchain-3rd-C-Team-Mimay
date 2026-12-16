package com.jollibhauz.api.admin;

import static java.util.Objects.requireNonNull;

import com.jollibhauz.api.config.UploadValidation;
import tools.jackson.core.JacksonException;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;
import jakarta.validation.Valid;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.sql.Statement;
import java.sql.Types;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.time.YearMonth;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import jakarta.servlet.http.HttpServletRequest;
import com.jollibhauz.api.config.SessionService;
import org.jspecify.annotations.NonNull;
import org.jspecify.annotations.Nullable;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.MediaTypeFactory;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/admin")
public class AdminController {
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String UNREAD_MESSAGE = "status='new' AND viewed_at IS NULL AND responded_at IS NULL";
    private static final String UNREAD_APPLICATION = "tp.application_unread AND tp.tenant_status='pending' AND tp.is_deleted=FALSE";
    private static final String UNREAD_APPLICATION_LEASE = "l.application_unread AND l.is_deleted=FALSE AND tp.is_deleted=FALSE";
    private static final String MESSAGE_FIELDS = """
            inquiry_id AS id,full_name AS fullName,phone,email,status,
            tenant_type_or_concern AS concern,created_at AS createdAt,
            (%s) AS unread,(status='contacted' OR responded_at IS NOT NULL) AS contacted
            """.formatted(UNREAD_MESSAGE);
    private static final String OUTSTANDING_BILLINGS = """
            FROM invoices i
            JOIN leases l ON l.lease_id=i.lease_id
            JOIN tenant_profiles tp ON tp.tenant_id=l.tenant_id
            LEFT JOIN (
                SELECT invoice_id,SUM(amount) AS amountPaid FROM payments
                WHERE status='confirmed' AND invoice_id IS NOT NULL GROUP BY invoice_id
            ) paid ON paid.invoice_id=i.invoice_id
            WHERE i.is_deleted=FALSE AND i.status<>'void' AND l.is_deleted=FALSE AND tp.is_deleted=FALSE
                AND i.amount_due>COALESCE(paid.amountPaid,0)
            """;
    private static final String TENANT_BALANCE = """
            COALESCE((SELECT SUM(GREATEST(i.amount_due-COALESCE((
                SELECT SUM(p.amount) FROM payments p
                WHERE p.invoice_id=i.invoice_id AND p.status='confirmed'
            ),0),0))
                FROM invoices i JOIN leases bill_lease ON bill_lease.lease_id=i.lease_id
                WHERE bill_lease.tenant_id=tp.tenant_id AND i.status<>'void' AND i.is_deleted=FALSE),0)
            """.strip();
    private static final String ROOM_DISPLAY_NAME = """
            COALESCE(NULLIF(TRIM(r.name),''),NULLIF(CONCAT_WS(' - ',
                NULLIF(TRIM(r.building),''),COALESCE(NULLIF(TRIM(r.category),''),NULLIF(TRIM(r.floor),'')),
                CONCAT('Room ',r.room_code,CASE WHEN NULLIF(TRIM(r.room_number),'') IS NULL
                    THEN '' ELSE CONCAT('-',TRIM(r.room_number)) END)),''),'—')
            """.strip();
    private static final String REQUESTED_ROOM_NAME = ROOM_DISPLAY_NAME.replace("r.", "requested.");
    private static final String TENANT_PHOTO_JOIN =
            " LEFT JOIN users wp ON wp.user_id=COALESCE(tp.website_user_id,tp.user_id) ";
    private static final String TENANT_CONTACT_FIELDS = """
            IF(wp.profile_email IS NULL,tp.full_name,wp.full_name) AS fullName,
            COALESCE(wp.profile_email,tp.contact_email,u.email) AS email,
            IF(wp.profile_email IS NULL,tp.phone,wp.profile_phone) AS phone,
            IF(wp.profile_email IS NULL,tp.address,wp.profile_address) AS address
            """;
    private static final String USE_WEBSITE_PHOTO = """
            wp.profile_photo_type IS NOT NULL AND
                (tp.website_photo_admin_revision IS NULL OR tp.website_photo_admin_revision<>wp.profile_photo_revision)
            """;
    private static final String TENANT_PHOTO_REFERENCE = """
            CASE WHEN %s THEN CONCAT('website:',wp.profile_photo_revision) ELSE tp.profile_photo_url END
            """.formatted(USE_WEBSITE_PHOTO);
    private static final String TENANT_ROOM_JOINS = """
            LEFT JOIN leases l ON l.lease_id=(
                SELECT active_lease.lease_id FROM leases active_lease
                WHERE active_lease.tenant_id=tp.tenant_id AND active_lease.lease_status='active'
                    AND active_lease.is_deleted=FALSE
                ORDER BY active_lease.start_date DESC,active_lease.lease_id DESC LIMIT 1
            )
            LEFT JOIN rooms r ON r.room_id=l.room_id
            """;
    private static final String AVAILABLE_ROOM_COUNT = """
            SELECT COUNT(*) FROM rooms r JOIN room_types rt ON rt.room_type_id=r.room_type_id
            WHERE r.status IN ('available','occupied') AND COALESCE(r.capacity,rt.capacity) > (
                SELECT COUNT(*) FROM leases l
                WHERE l.room_id=r.room_id AND l.lease_status='active' AND l.is_deleted=FALSE
            )
            """.strip();
    private static final String LEGACY_DEPOSIT_CANDIDATE = """
            i.invoice_type='rent' AND l.deposit_amount>0
            AND DATE_FORMAT(i.billing_period_start,'%Y-%m')=DATE_FORMAT(l.start_date,'%Y-%m')
            AND NOT EXISTS(SELECT 1 FROM invoice_charges c WHERE c.invoice_id=i.invoice_id AND c.charge_type='security_deposit')
            """.strip();
    private static final String SAVED_LEGACY_DEPOSIT = """
            (SELECT CAST(JSON_UNQUOTE(JSON_EXTRACT(a.details_json,'$.amount')) AS DECIMAL(12,2))
             FROM audit_logs a WHERE a.entity_type='invoice' AND a.entity_id=i.invoice_id
               AND a.action='billing_legacy_deposit'
             ORDER BY a.audit_log_id DESC LIMIT 1)
            """.strip();
    private static final String BILLED_CHARGES = "COALESCE((SELECT SUM(c.amount) FROM invoice_charges c WHERE c.invoice_id=i.invoice_id),0)";
    private static final String ITEMIZED_DEPOSIT = "(SELECT SUM(c.amount) FROM invoice_charges c WHERE c.invoice_id=i.invoice_id AND c.charge_type='security_deposit')";
    private static final String BILLED_LEGACY_DEPOSIT = "CASE WHEN " + LEGACY_DEPOSIT_CANDIDATE
            + " THEN COALESCE(" + SAVED_LEGACY_DEPOSIT
            + ",LEAST(l.deposit_amount,GREATEST(i.amount_due-l.monthly_rent-" + BILLED_CHARGES + ",0))) ELSE 0 END";
    private final JdbcTemplate jdbc;
    private final JsonMapper webJson;
    private final PasswordEncoder passwordEncoder;
    private final AdminActivityLog activityLog;
    private final AdminReplyMailer replyMailer;
    private final TenantDocumentStorage documentStorage;
    private final SessionService sessions;
    private final SecureRandom secureRandom = new SecureRandom();
    @Value("${app.upload-dir:uploads}")
    private String uploadDir;

    public AdminController(JdbcTemplate jdbc, PasswordEncoder passwordEncoder, AdminActivityLog activityLog,
            AdminReplyMailer replyMailer, TenantDocumentStorage documentStorage, JsonMapper webJson, SessionService sessions) {
        this.webJson = webJson;
        this.jdbc = jdbc;
        this.passwordEncoder = passwordEncoder;
        this.activityLog = activityLog;
        this.replyMailer = replyMailer;
        this.documentStorage = documentStorage;
        this.sessions = sessions;
    }

    public record StaffAccountCreate(@NotBlank @Size(max=100) String username,
            @NotBlank @jakarta.validation.constraints.Email @Size(max=255) String email,
            @NotBlank @Size(min=8, max=72) String password) {}

    @GetMapping("/staff-accounts")
    public List<Map<String,Object>> staffAccounts() {
        var accounts = jdbc.queryForList("""
                SELECT u.user_id AS id,u.username,u.email,u.created_at AS createdAt
                FROM users u JOIN roles r ON r.role_id=u.role_id
                WHERE r.name='staff' AND u.status<>'inactive' ORDER BY u.created_at DESC,u.user_id DESC
                """);
        for (var account : accounts) {
            long id = ((Number) account.get("id")).longValue();
            account.put("status", sessions.isPresent(id) ? "Online" : "Offline");
        }
        return accounts;
    }

    @DeleteMapping("/staff-accounts/{id}")
    @Transactional
    public void deleteStaffAccount(@PathVariable long id) {
        int changed = jdbc.update("""
                UPDATE users u JOIN roles r ON r.role_id=u.role_id SET u.status='inactive'
                WHERE u.user_id=? AND r.role_id=3 AND r.name='staff' AND u.status<>'inactive'
                """, id);
        if (changed == 0) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Staff account was not found.");
        String username = jdbc.queryForObject("SELECT username FROM users WHERE user_id=?", String.class, id);
        activityLog.record("staff_deleted", "Staff account deleted", "account", id, "Deleted staff account " + username + ".");
    }

    @PostMapping("/staff-accounts")
    @Transactional
    public Map<String,Object> createStaffAccount(@Valid @RequestBody StaffAccountCreate request) {
        String username = request.username().strip();
        String email = request.email().strip().toLowerCase(Locale.ROOT);
        jdbc.update("INSERT IGNORE INTO roles (role_id,name) VALUES (3,'staff')");
        if (jdbc.queryForList("SELECT role_id FROM roles WHERE role_id=3 AND name='staff'", Long.class).isEmpty()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Role 3 must be assigned to staff.");
        }
        if (!jdbc.queryForList("SELECT user_id FROM users WHERE username IN (?,?) OR email IN (?,?) FOR UPDATE",
                Long.class, username, email, username, email).isEmpty()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "That username or email is already in use.");
        }
        if (request.password().getBytes(StandardCharsets.UTF_8).length > 72) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Password exceeds the 72-byte limit.");
        }
        try {
            jdbc.update("INSERT INTO users (role_id,username,email,password_hash,status) VALUES (3,?,?,?,'active')",
                    username, email, passwordEncoder.encode(request.password()));
        } catch (DuplicateKeyException ex) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "That username or email is already in use.");
        }
        Long staffId = jdbc.queryForObject("SELECT user_id FROM users WHERE username=?", Long.class, username);
        activityLog.record("staff_created", "Staff account created", "account", staffId, "Created staff account " + username + ".");
        return Map.of("message", "Staff account created.");
    }

    @GetMapping("/activity-logs")
    public AdminActivityLog.Page activityLogs(@RequestParam(defaultValue="") String query,
            @RequestParam(defaultValue="0") int page, @RequestParam(defaultValue="10") int pageSize) {
        if (page < 0 || pageSize < 1 || pageSize > 50 || query.length() > 200) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid activity log search or page size");
        }
        return activityLog.list(query, page, pageSize);
    }

    @GetMapping("/activity-logs/{entryId}")
    public AdminActivityLog.Entry activityLogEntry(@PathVariable long entryId) {
        return activityLog.find(entryId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Log entry was not found"));
    }

    public record TenantCreate(@NotBlank @Size(max=150) String fullName, @Size(max=254) String email, @Size(max=11) @Pattern(regexp="[0-9]*") String phone, @Size(max=500) String address,
            @Size(max=20) String gender, @Size(max=150) String emergencyContactName, @Size(max=11) @Pattern(regexp="[0-9]*") String emergencyContactPhone,
            @Size(max=30) String tenantStatus, boolean createLogin, @Size(max=50) String username, @Size(max=72) String password, @Size(max=20) List<@Valid SocialAccountInput> socialAccounts,
            @Valid InitialLeaseInput initialLease) {}
    public record TenantUpdate(@NotBlank @Size(max=150) String fullName, @Size(max=254) String email, @Size(max=11) @Pattern(regexp="[0-9]*") String phone, @Size(max=500) String address,
            @Size(max=20) String gender, @Size(max=150) String emergencyContactName, @Size(max=11) @Pattern(regexp="[0-9]*") String emergencyContactPhone,
            @Size(max=30) String tenantStatus, @Size(max=20) List<@Valid SocialAccountInput> socialAccounts,
            boolean createLogin, @Size(max=50) String username, @Size(max=72) String password,
            LocalDate requestedStartDate, LocalDate requestedEndDate) {}
    public record SocialAccountInput(@Size(max=40) String platform, @Size(max=150) String accountName, @Size(max=2048) String profileUrl) {}
    public record InitialLeaseInput(@Min(1) Long roomId, LocalDate moveInDate, LocalDate endDate,
            boolean generateBilling, boolean addSecurityDeposit, @Size(max=2000) String notes) {}
    public record RoomCreate(@Min(1) Long roomTypeId, @NotBlank @Size(max=30) String roomCode, @NotBlank @Size(max=30) String roomNumber, @Size(max=150) String building,
            @Size(max=150) String name, @Size(max=100) String category, @NotNull @Min(1) Integer capacity, @NotNull @DecimalMin("0.00") BigDecimal monthlyRate,
            @Size(max=100) String floor, @NotBlank @Size(max=30) String status, boolean isPublished, @Size(max=2000) String publicSummary,
            @Size(max=5000) String description, @Min(0) Integer roomsLeftOverride, @Min(0) Integer sortOrder,
            @Size(max=2048) String primaryImage, Boolean showInGallery, @Size(max=200) String galleryTitle, @Size(max=2000) String galleryDescription,
            @Size(max=12) List<@Size(max=2048) String> additionalImages) {}
    public record LeaseCreate(@NotNull @Min(1) Long tenantId, @NotNull @Min(1) Long roomId, @NotNull LocalDate startDate, LocalDate endDate,
            @NotNull @DecimalMin("0.00") BigDecimal monthlyRent, @DecimalMin("0.00") BigDecimal securityDeposit, @DecimalMin("0.00") BigDecimal advanceLastMonthRent,
            @Min(1) Integer monthlyDueDay, @NotBlank @Size(max=30) String status, @Size(max=5000) String terms) {}
    public record LeaseRestore(@NotNull @Min(1) Long tenantId, @NotNull @Min(1) Long roomId,
            @NotNull LocalDate startDate, LocalDate endDate,
            @NotBlank String status, @NotNull @DecimalMin("0.00") BigDecimal monthlyRent,
            @NotNull @DecimalMin("0.00") BigDecimal securityDeposit,
            @NotNull @DecimalMin("0.00") BigDecimal advanceLastMonthRent,
            @NotNull @Min(1) Integer monthlyDueDay, @Size(max=5000) String terms) {}
    public record PaymentRecord(@Min(1) Long invoiceId, @NotNull @DecimalMin(value="0.01") BigDecimal amount, @NotBlank @Size(max=40) String paymentMethod,
            @Size(max=200) String externalReference, @NotNull LocalDate paidDate, @NotBlank @Size(max=30) String paymentFor,
            @Size(max=255) String description, LocalDate coverageMonth, @Size(max=10000) String notes) {
        public PaymentRecord(Long invoiceId,BigDecimal amount,String paymentMethod,String externalReference,LocalDate paidDate) {
            this(invoiceId,amount,paymentMethod,externalReference,paidDate,"room_rent",null,null,null);
        }
    }
    public record PaymentUpdate(@NotNull @DecimalMin(value="0.01") BigDecimal amount, @NotBlank @Size(max=40) String paymentMethod,
            @Size(max=200) String externalReference, @NotNull LocalDate paidDate, @NotBlank @Size(max=30) String paymentFor,
            @Size(max=255) String description, LocalDate coverageMonth, @Size(max=10000) String notes, Long invoiceId) {}
    public record DepositStatusUpdate(@NotBlank @Pattern(regexp="unused|used|refunded") String status,
            @DecimalMin("0.00") BigDecimal billedAmount,
            @Pattern(regexp="unused|used|refunded") String currentStatus) {}
    public record BillingPayment(@NotNull @DecimalMin("0.01") BigDecimal amount, @NotBlank @Size(max=40) String paymentMethod,
            @Size(max=200) String externalReference, @NotNull LocalDate paidDate, LocalDate coverageMonth, @Size(max=255) String description) {}
    public record BillingCharge(Long id, @Size(max=200) String description, @NotBlank @Size(max=30) String type,
            @NotNull @DecimalMin(value="0.00") BigDecimal amount) {}
    public record BillingCreate(@NotNull @Min(1) Long leaseId, boolean includeRent, LocalDate coverageMonth,
            @NotNull LocalDate issuedDate, @NotNull LocalDate dueDate, @Size(max=10000) String notes,
            @Size(max=30) List<@Valid BillingCharge> charges, BigDecimal paymentAmount, String paymentMethod,
            LocalDate paidDate, @Size(max=200) String paymentReference, String status,
            @Size(max=255) String paymentDescription) {}
    public record BillingUpdate(@NotNull LocalDate issuedDate, @NotNull LocalDate dueDate, LocalDate coverageMonth,
            @Size(max=10000) String notes,
            Boolean includeRent, @Size(max=30) List<@Valid BillingCharge> charges, @Size(max=2000) String correctionReason,
            @Size(max=30) String status, @Size(max=40) String directPaymentMethod, LocalDate directPaymentDate,
            @DecimalMin(value="0.00") BigDecimal paymentAmount, @Size(max=40) String paymentMethod,
            LocalDate paymentDate, @Size(max=200) String paymentReference,
            @Size(max=255) String paymentDescription) {}

    @GetMapping("/dashboard/summary")
    @Transactional(readOnly = true)
    public Map<String, Object> summary() {
        LocalDate today = LocalDate.now(ZoneId.of("Asia/Manila"));
        LocalDate monthStart = today.withDayOfMonth(1);
        LocalDate nextMonth = monthStart.plusMonths(1);
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("tenants", one("SELECT COUNT(*) FROM tenant_profiles WHERE tenant_status='active' AND is_deleted=FALSE"));
        m.put("totalTenants", one("SELECT COUNT(*) FROM tenant_profiles WHERE is_deleted=FALSE"));
        m.put("availableRooms", one(requireNonNull(AVAILABLE_ROOM_COUNT)));
        var occupancy = jdbc.queryForMap("""
                SELECT COUNT(*) AS totalRooms, COUNT(current_leases.room_id) AS occupiedRooms,
                       COALESCE(ROUND(100.0 * COUNT(current_leases.room_id) / NULLIF(COUNT(*),0)),0) AS occupancyPercent
                FROM rooms r
                LEFT JOIN (
                    SELECT DISTINCT l.room_id
                    FROM leases l JOIN tenant_profiles tp ON tp.tenant_id=l.tenant_id
                    WHERE l.lease_status='active' AND l.is_deleted=FALSE
                      AND tp.tenant_status='active' AND tp.is_deleted=FALSE
                      AND l.start_date<=? AND (l.end_date IS NULL OR l.end_date>=?)
                ) current_leases ON current_leases.room_id=r.room_id
                WHERE r.status<>'inactive'
                """, today, today);
        m.putAll(occupancy);
        m.put("openInquiries", one("SELECT COUNT(*) FROM inquiries WHERE status IN ('new','contacted')"));
        BigDecimal approvedPayments = nz(jdbc.queryForObject("""
                SELECT SUM(amount) FROM payments
                WHERE status='confirmed' AND paid_at>=? AND paid_at<?
                """, BigDecimal.class, monthStart, nextMonth));
        BigDecimal refunds = nz(jdbc.queryForObject("""
                SELECT SUM(LEAST(p.amount,
                    CAST(a.details_json->>'$.amount' AS DECIMAL(12,2)),
                    COALESCE(CAST(a.details_json->>'$.statusAmount' AS DECIMAL(12,2)), p.amount)))
                FROM audit_logs a JOIN payments p ON p.payment_id=a.entity_id
                WHERE p.status='confirmed' AND a.entity_type='payment' AND a.action='security_deposit_status'
                  AND a.details_json->>'$.status'='refunded' AND a.created_at>=? AND a.created_at<?
                  AND NOT EXISTS (SELECT 1 FROM audit_logs newer
                      WHERE newer.entity_type=a.entity_type AND newer.entity_id=a.entity_id
                        AND newer.action=a.action AND newer.audit_log_id>a.audit_log_id)
                """, BigDecimal.class, monthStart, nextMonth));
        BigDecimal collections = approvedPayments.subtract(refunds);
        m.put("monthlyCollections", collections);
        m.put("expectedMonthlyRent", nz(jdbc.queryForObject("""
                SELECT SUM(l.monthly_rent)
                FROM leases l JOIN tenant_profiles tp ON tp.tenant_id=l.tenant_id
                WHERE l.lease_status='active' AND l.is_deleted=FALSE AND tp.is_deleted=FALSE
                  AND tp.tenant_status='active' AND l.start_date<=? AND (l.end_date IS NULL OR l.end_date>=?)
                """, BigDecimal.class, today, today)));
        BigDecimal expenses = nz(jdbc.queryForObject("""
                SELECT SUM(amount) FROM expenses WHERE expense_date>=? AND expense_date<?
                """, BigDecimal.class, monthStart, nextMonth));
        m.put("monthlyExpenses", expenses);
        m.put("outstanding", nz(jdbc.queryForObject(
                "SELECT SUM(i.amount_due-COALESCE(paid.amountPaid,0)) " + OUTSTANDING_BILLINGS,
                BigDecimal.class)));
        m.put("pendingProofs", one("SELECT COUNT(*) FROM payment_proofs pp JOIN payments p ON p.payment_id=pp.payment_id JOIN tenant_profiles tp ON tp.tenant_id=p.tenant_id WHERE pp.status='pending' AND p.status<>'void' AND tp.is_deleted=FALSE AND tp.tenant_status='active'"));
        m.put("ledgerTransactions", one("SELECT COUNT(*) FROM ledger_transactions"));
        m.put("netIncome", collections.subtract(expenses));
        return m;
    }

    @GetMapping("/dashboard/upcoming-expirations")
    public List<Map<String, Object>> upcomingExpirations() {
        LocalDate today = LocalDate.now(ZoneId.of("Asia/Manila"));
        return jdbc.queryForList(requireNonNull("""
                SELECT l.lease_id AS leaseId,
                       CONCAT(DATE_FORMAT(l.start_date,'%%Y%%m'),'-',LPAD(l.lease_id,5,'0')) AS leaseNumber,
                       DATE_FORMAT(l.end_date,'%%Y-%%m-%%d') AS endDate, DATEDIFF(l.end_date,?) AS daysRemaining,
                       tp.tenant_id AS tenantId,
                       tp.full_name AS tenantName,%s AS profilePhotoUrl,
                       r.room_code AS roomCode,
                       COALESCE(NULLIF(TRIM(r.name),''),CONCAT_WS(' - ',NULLIF(TRIM(r.building),''),COALESCE(NULLIF(TRIM(r.category),''),NULLIF(TRIM(r.floor),'')),CONCAT('Room ',r.room_code,CASE WHEN NULLIF(TRIM(r.room_number),'') IS NULL THEN '' ELSE CONCAT('-',TRIM(r.room_number)) END))) AS roomName
                FROM leases l JOIN tenant_profiles tp ON tp.tenant_id=l.tenant_id
                %s
                JOIN rooms r ON r.room_id=l.room_id
                WHERE l.lease_status='active' AND l.is_deleted=FALSE AND tp.is_deleted=FALSE AND tp.tenant_status='active'
                  AND l.start_date<=? AND l.end_date BETWEEN ? AND ?
                ORDER BY l.end_date LIMIT 10
                """.formatted(TENANT_PHOTO_REFERENCE, TENANT_PHOTO_JOIN)), today, today, today, today.plusDays(30));
    }

    @GetMapping("/sidebar-counts")
    public Map<String,Object> sidebarCounts(HttpServletRequest request) {
        if (request.isUserInRole("STAFF")) sessions.markPresent(request);
        long outstanding = one("SELECT COUNT(*) " + OUTSTANDING_BILLINGS);
        Map<String,Object> counts = jdbc.queryForMap(requireNonNull("""
                SELECT (SELECT COUNT(*) FROM inquiries WHERE status IN ('new','contacted')) AS overview,
                       (SELECT COUNT(*) FROM inquiries WHERE %s) AS messages,
                       (SELECT COUNT(*) FROM tenant_profiles WHERE tenant_status='pending' AND is_deleted=FALSE) AS tenants,
                       (SELECT COUNT(*) FROM tenant_profiles tp WHERE %s) AS unreadApplications,
                       (%s) AS rooms,
                       (SELECT COUNT(*) FROM leases l JOIN tenant_profiles tp ON tp.tenant_id=l.tenant_id
                        WHERE %s) AS leases,
                       (SELECT COUNT(*) FROM payments WHERE status='pending') AS pendingPayments,
                       (SELECT COUNT(*) FROM ledger_transactions) AS ledger
                """.formatted(UNREAD_MESSAGE, UNREAD_APPLICATION, AVAILABLE_ROOM_COUNT, UNREAD_APPLICATION_LEASE)));
        counts.put("billings", outstanding);
        counts.put("payments", outstanding + ((Number) counts.remove("pendingPayments")).longValue());
        return counts;
    }

    @GetMapping({"/dashboard/recent-messages", "/dashboard/recent-inquiries"})
    public List<Map<String, Object>> recentMessages() {
        return jdbc.queryForList("SELECT " + MESSAGE_FIELDS
                + "FROM inquiries ORDER BY created_at DESC,inquiry_id DESC LIMIT 8");
    }

    @GetMapping("/messages")
    public List<Map<String, Object>> messages() {
        return jdbc.queryForList("SELECT " + MESSAGE_FIELDS
                + ",message FROM inquiries ORDER BY created_at DESC,inquiry_id DESC");
    }

    @PutMapping("/messages/{messageId}/viewed")
    @Transactional
    public ResponseEntity<Void> markMessageViewed(@PathVariable long messageId) {
        jdbc.update("UPDATE inquiries SET viewed_at=CURRENT_TIMESTAMP WHERE inquiry_id=? AND "
                + UNREAD_MESSAGE, messageId);
        return ResponseEntity.noContent().build();
    }

    public record MessageReply(@NotBlank @Size(max=200) String subject, @NotBlank @Size(max=10000) String body) {}

    @PostMapping("/messages/{messageId}/reply")
    public ResponseEntity<Void> replyToMessage(@PathVariable long messageId, @Valid @RequestBody MessageReply reply) {
        if (reply.subject().indexOf('\r') >= 0 || reply.subject().indexOf('\n') >= 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "The email subject must be on one line.");
        }
        Map<String, Object> contact = messageContact(messageId);
        String email = (String) contact.get("email");
        String guestName = (String) contact.get("fullName");
        String subject = reply.subject().strip();
        if (email == null) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "This message has no valid email address.");
        replyMailer.send(email.strip(), guestName, subject, reply.body().strip());
        jdbc.update("""
                UPDATE inquiries
                SET status=CASE WHEN status='new' THEN 'contacted' ELSE status END,
                    viewed_at=COALESCE(viewed_at,CURRENT_TIMESTAMP),responded_at=CURRENT_TIMESTAMP
                WHERE inquiry_id=?
                """, messageId);
        activityLog.record("message_replied", "Message replied", "inquiry", messageId,
                "Sent an email reply to " + guestName + " (" + email.strip() + ") with subject “" + subject + "”.");
        return ResponseEntity.noContent().build();
    }

    private Map<String, Object> messageContact(long messageId) {
        return jdbc.queryForList("SELECT full_name AS fullName,email FROM inquiries WHERE inquiry_id=?", messageId)
                .stream().findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Message was not found."));
    }

    @GetMapping("/tenants")
    public List<Map<String, Object>> tenants() {
        return jdbc.queryForList(requireNonNull("""
                SELECT tp.tenant_id AS id, %s, tp.gender, tp.tenant_status AS status,
                       (%s) AS applicationUnread,
                       tp.is_deleted AS isTenantDeleted,
                       l.lease_id IS NOT NULL AS hasActiveLease,
                       %s AS outstandingBalance,
                       %s AS room,
                       CASE WHEN requested.room_id IS NOT NULL THEN %s END AS requestedRoom
                FROM tenant_profiles tp JOIN users u ON u.user_id=tp.user_id
                %s
                LEFT JOIN rooms requested ON requested.room_id=tp.requested_room_id
                WHERE tp.is_deleted=FALSE
                ORDER BY tp.created_at DESC
                """.formatted(TENANT_CONTACT_FIELDS, UNREAD_APPLICATION, TENANT_BALANCE, ROOM_DISPLAY_NAME, REQUESTED_ROOM_NAME, TENANT_PHOTO_JOIN + TENANT_ROOM_JOINS)));
    }

    @PutMapping("/tenants/{tenantId}/application-viewed")
    public ResponseEntity<Void> markApplicationViewed(@PathVariable long tenantId) {
        jdbc.update("UPDATE tenant_profiles tp SET application_unread=FALSE WHERE tenant_id=? AND " + UNREAD_APPLICATION,
                tenantId);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/tenants/{applicationId}/move-application/{tenantId}")
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Map<String, Object> moveRoomApplication(@PathVariable long applicationId, @PathVariable long tenantId) {
        var profiles = jdbc.queryForList("""
                SELECT tp.tenant_id AS id,tp.tenant_status AS status,tp.full_name AS name,tp.phone,
                       tp.application_key AS applicationKey,tp.requested_room_id AS roomId,
                       tp.requested_start_date AS startDate,tp.requested_end_date AS endDate,
                       COALESCE(tp.website_user_id,
                           CASE WHEN u.password_hash IS NOT NULL OR u.google_subject IS NOT NULL THEN u.user_id END) AS loginId
                FROM tenant_profiles tp JOIN users u ON u.user_id=tp.user_id
                WHERE tp.tenant_id IN (?,?) AND tp.is_deleted=FALSE ORDER BY tp.tenant_id FOR UPDATE
                """, applicationId, tenantId);
        if (profiles.size() != 2) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Both tenant profiles must still exist.");
        }
        var source = profiles.stream().filter(profile -> ((Number) profile.get("id")).longValue() == applicationId)
                .findFirst().orElseThrow();
        var target = profiles.stream().filter(profile -> profile != source).findFirst().orElseThrow();
        if (!"pending".equals(source.get("status")) || source.get("applicationKey") == null || source.get("roomId") == null
                || !List.of("active", "inactive").contains(target.get("status"))
                || blank((String) source.get("phone")) || !source.get("phone").equals(target.get("phone"))
                || !((String) source.get("name")).strip().equalsIgnoreCase(((String) target.get("name")).strip())) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "These records no longer match an existing tenant and a pending room application.");
        }
        Object sourceLogin = source.get("loginId");
        Object targetLogin = target.get("loginId");
        if (sourceLogin != null && targetLogin != null && !sourceLogin.equals(targetLogin)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "These profiles use different sign-in accounts.");
        }
        if (Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM leases WHERE tenant_id=? AND lease_status='active' AND is_deleted=FALSE)
                    OR EXISTS(SELECT 1 FROM leases WHERE tenant_id=?)
                    OR EXISTS(SELECT 1 FROM bookings WHERE tenant_id=?)
                    OR EXISTS(SELECT 1 FROM payments WHERE tenant_id=?)
                    OR EXISTS(SELECT 1 FROM tenant_documents WHERE tenant_id=?)
                """, Boolean.class, tenantId, applicationId, applicationId, applicationId, applicationId))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "The existing tenant must have no active lease and the duplicate must have no lease, booking, payment, or document records.");
        }
        jdbc.update("""
                UPDATE tenant_profiles SET application_key=NULL,application_unread=FALSE,is_deleted=TRUE
                WHERE tenant_id=?
                """, applicationId);
        jdbc.update("""
                UPDATE tenant_profiles SET tenant_status='pending',application_unread=TRUE,application_key=?,
                    requested_room_id=?,requested_start_date=?,requested_end_date=?,
                    website_user_id=COALESCE(?,website_user_id)
                WHERE tenant_id=?
                """, source.get("applicationKey"), source.get("roomId"), source.get("startDate"), source.get("endDate"),
                targetLogin == null ? sourceLogin : null, tenantId);
        activityLog.record("tenant_updated", "Room application moved", "tenant", tenantId,
                "Moved the pending room application from duplicate tenant #" + applicationId + ".");
        return Map.of("tenantId", tenantId);
    }

    @PostMapping("/tenants")
    @Transactional
    public Map<String, Object> createTenant(@Valid @RequestBody TenantCreate request) {
        if (blank(request.fullName())) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Full name is required");
        String email;
        String username;
        if (request.createLogin()) {
            if (blank(request.username()) || blank(request.password()))
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Username and password are required to create a login account");
            if (request.username().trim().length() < 3 || request.password().length() < 8)
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Username must be at least 3 characters and password at least 8 characters");
            username = request.username().trim();
        } else {
            username = usernameFor(request.fullName());
        }
        email = blank(request.email()) ? "tenant-" + randomHex(8) + "@local.invalid" : request.email().trim().toLowerCase();
        Integer duplicate = jdbc.queryForObject("SELECT COUNT(*) FROM users WHERE username=? OR email=?", Integer.class, username, email);
        if (duplicate != null && duplicate > 0)
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Username or email is already in use");
        long roleId = Objects.requireNonNull(
                jdbc.queryForObject("SELECT role_id FROM roles WHERE name='tenant'", Long.class),
                "Tenant role is missing");
        String password = request.createLogin() ? request.password() : null;
        String accountStatus = request.createLogin() ? "active" : "inactive";
        KeyHolder key = new GeneratedKeyHolder();
        jdbc.update(connection -> {
            var ps = connection.prepareStatement("INSERT INTO users (role_id,username,email,password_hash,status,email_verified) VALUES (?,?,?,?,?,?)", Statement.RETURN_GENERATED_KEYS);
            ps.setLong(1, roleId);
            ps.setString(2, username);
            ps.setString(3, email);
            if (password == null) ps.setNull(4, Types.VARCHAR); else ps.setString(4, passwordEncoder.encode(password));
            ps.setString(5, accountStatus);
            ps.setBoolean(6, !blank(request.email()));
            return ps;
        }, key);
        long userId = generatedId(key);
        String tenantStatus = blank(request.tenantStatus()) ? "pending" : request.tenantStatus().toLowerCase();
        jdbc.update("""
                INSERT INTO tenant_profiles (user_id,full_name,phone,address,gender,emergency_contact_name,emergency_contact_phone,tenant_status)
                VALUES (?,?,?,?,?,?,?,?)
                """, userId, request.fullName().trim(), request.phone(), request.address(),
                blank(request.gender()) ? null : request.gender().toLowerCase(),
                nullIfBlank(request.emergencyContactName()), nullIfBlank(request.emergencyContactPhone()), tenantStatus);
        long tenantId = Objects.requireNonNull(
                jdbc.queryForObject("SELECT tenant_id FROM tenant_profiles WHERE user_id=?", Long.class, userId),
                "Tenant profile was not created");
        if (request.socialAccounts() != null) {
            for (SocialAccountInput social : request.socialAccounts()) {
                if (social != null && !blank(social.platform())) {
                    jdbc.update("INSERT INTO tenant_social_accounts (tenant_id,platform,account_name,profile_url) VALUES (?,?,?,?)",
                            tenantId, social.platform().trim().toLowerCase(), social.accountName(), social.profileUrl());
                }
            }
        }
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("tenantId", tenantId);
        response.put("username", username);
        response.put("email", email);
        response.put("loginCreated", request.createLogin());
        activityLog.record("tenant_created", "Tenant created", "tenant", tenantId,
                "Created tenant #%d (%s) with %s status%s.".formatted(tenantId, request.fullName().trim(),
                        tenantStatus, request.createLogin() ? " and enabled a login account" : ""));
        if (request.initialLease() != null) response.putAll(createInitialLease(tenantId, request.initialLease()));
        return response;
    }

    @PostMapping(value = "/tenants/{tenantId}/documents", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional
    public Map<String, Object> uploadTenantDocument(@PathVariable long tenantId,
            @RequestParam("documentName") String documentName, @RequestParam("file") MultipartFile file) {
        Integer exists = jdbc.queryForObject("SELECT COUNT(*) FROM tenant_profiles WHERE tenant_id=?", Integer.class, tenantId);
        if (exists == null || exists == 0) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Tenant was not found");
        String storedName = documentStorage.store(tenantId, documentName, file);
        activityLog.record("tenant_document_uploaded", "Tenant document uploaded", "tenant", tenantId,
                "Uploaded document \"%s\" for tenant #%d.".formatted(documentName.strip(), tenantId));
        return Map.of("message", "Document uploaded", "fileName", storedName);
    }

    @GetMapping("/tenants/{tenantId}")
    public Map<String, Object> tenantDetails(@PathVariable long tenantId) {
        Map<String, Object> tenant;
        try {
            tenant = jdbc.queryForMap(requireNonNull("""
                    SELECT tp.tenant_id AS id,tp.user_id AS userId,%s,tp.gender,
                           tp.emergency_contact_name AS emergencyContactName,tp.emergency_contact_phone AS emergencyContactPhone,
                           tp.tenant_status AS status,tp.is_deleted AS isTenantDeleted,%s AS profilePhotoUrl,
                           (tp.website_user_id IS NOT NULL OR u.password_hash IS NOT NULL OR u.google_subject IS NOT NULL) AS hasLogin,
                           CASE WHEN tp.website_user_id IS NOT NULL THEN wp.username WHEN u.password_hash IS NOT NULL OR u.google_subject IS NOT NULL THEN u.username END AS username,
                           u.status AS accountStatus,
                           tp.requested_start_date AS requestedStartDate,tp.requested_end_date AS requestedEndDate,
                           (%s) AS applicationUnread,
                           %s AS currentRoom,
                           CASE WHEN requested.room_id IS NOT NULL THEN %s END AS requestedRoom
                    FROM tenant_profiles tp JOIN users u ON u.user_id=tp.user_id
                    %s
                    %s
                    LEFT JOIN rooms requested ON requested.room_id=tp.requested_room_id
                    WHERE tp.tenant_id=?
                    """.formatted(TENANT_CONTACT_FIELDS, TENANT_PHOTO_REFERENCE, UNREAD_APPLICATION, ROOM_DISPLAY_NAME, REQUESTED_ROOM_NAME,
                            TENANT_PHOTO_JOIN, TENANT_ROOM_JOINS)), tenantId);
        } catch (org.springframework.dao.EmptyResultDataAccessException ex) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Tenant was not found");
        }
        tenant.put("socialAccounts", jdbc.queryForList("SELECT social_account_id AS id,platform,account_name AS accountName,profile_url AS profileUrl FROM tenant_social_accounts WHERE tenant_id=? ORDER BY social_account_id", tenantId));
        tenant.put("documents", jdbc.queryForList("SELECT document_id AS id,document_name AS documentName,SUBSTRING_INDEX(file_path,'/',-1) AS fileName,mime_type AS mimeType,uploaded_at AS uploadedAt FROM tenant_documents WHERE tenant_id=? ORDER BY uploaded_at DESC", tenantId));
        tenant.put("leases", jdbc.queryForList(requireNonNull("""
                SELECT l.lease_id AS id,%s AS roomName,l.start_date AS startDate,l.end_date AS endDate,
                       l.monthly_rent AS monthlyRent,l.lease_status AS status
                FROM leases l JOIN rooms r ON r.room_id=l.room_id WHERE l.tenant_id=?
                ORDER BY l.start_date DESC
                """.formatted(ROOM_DISPLAY_NAME)), tenantId));
        return tenant;
    }

    @GetMapping("/tenants/{tenantId}/documents/{documentId}")
    public ResponseEntity<Resource> downloadTenantDocument(@PathVariable long tenantId, @PathVariable long documentId) {
        Map<String, Object> document;
        try { document = jdbc.queryForMap("SELECT document_name,file_path,mime_type FROM tenant_documents WHERE tenant_id=? AND document_id=?", tenantId, documentId); }
        catch (org.springframework.dao.EmptyResultDataAccessException ex) { throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Document was not found"); }
        Path path = safeUploadPath((String) document.get("file_path"), "tenant-documents", tenantId);
        if (path == null || !Files.isRegularFile(path)) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Document file was not found on the server");
        Object mimeValue = document.get("mime_type");
        String mime = MediaType.APPLICATION_OCTET_STREAM_VALUE;
        if (mimeValue != null) {
            String candidateMime = String.valueOf(mimeValue);
            if (List.of("application/pdf", "image/jpeg", "image/png", "image/webp").contains(candidateMime)) {
                mime = candidateMime;
            }
        }
        MediaType contentType = Objects.requireNonNull(
                MediaType.parseMediaType(Objects.requireNonNull(mime)));
        return ResponseEntity.ok().contentType(contentType)
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + path.getFileName() + "\"")
                .header("X-Content-Type-Options", "nosniff")
                .body(new FileSystemResource(path));
    }

    @DeleteMapping("/tenants/{tenantId}/documents/{documentId}")
    @Transactional
    public ResponseEntity<Void> removeTenantDocument(@PathVariable long tenantId, @PathVariable long documentId) {
        var documents = jdbc.queryForList("""
                SELECT document_name,file_path FROM tenant_documents
                WHERE tenant_id=? AND document_id=? FOR UPDATE
                """, tenantId, documentId);
        if (documents.isEmpty()) return ResponseEntity.noContent().build();
        var document = documents.get(0);
        String storedPath = (String) document.get("file_path");
        jdbc.update("DELETE FROM tenant_documents WHERE tenant_id=? AND document_id=?", tenantId, documentId);
        activityLog.record("tenant_document_removed", "Tenant document removed", "tenant", tenantId,
                "Removed document #%d (\"%s\") from tenant #%d.".formatted(documentId, document.get("document_name"), tenantId));
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                try {
                    Path file = UploadValidation.resolveConfined(uploadDir, storedPath, "tenant-documents", tenantId);
                    if (file != null) Files.deleteIfExists(file);
                } catch (java.io.IOException | RuntimeException ex) {
                    org.slf4j.LoggerFactory.getLogger(AdminController.class)
                            .warn("Could not clean up removed document {} for tenant {}", documentId, tenantId, ex);
                }
            }
        });
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/tenants/{tenantId}/photo")
    public ResponseEntity<Resource> tenantPhoto(@PathVariable long tenantId) {
        TenantPhoto photo = jdbc.query(requireNonNull("""
                SELECT tp.profile_photo_url, CASE WHEN %s THEN wp.profile_photo END AS websitePhoto,wp.profile_photo_type
                FROM tenant_profiles tp %s WHERE tp.tenant_id=?
                """.formatted(USE_WEBSITE_PHOTO, TENANT_PHOTO_JOIN)), row -> row.next()
                    ? new TenantPhoto(row.getString(1), row.getBytes(2), row.getString(3)) : null, tenantId);
        if (photo == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "No profile photo");
        byte[] photoBytes = photo.websitePhoto();
        String photoType = photo.websiteType();
        if (photoBytes != null && photoType != null) {
            return ResponseEntity.ok().contentType(MediaType.parseMediaType(photoType))
                    .header("X-Content-Type-Options", "nosniff").body(new ByteArrayResource(photoBytes));
        }
        String filePath = photo.adminPath();
        if (blank(filePath)) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "No profile photo");
        Path path = safeUploadPath(filePath, "tenant-photos", tenantId);
        if (path == null || !Files.isRegularFile(path)) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Profile photo file was not found on the server");
        MediaType type = Objects.requireNonNull(
                MediaTypeFactory.getMediaType(path.getFileName().toString()).orElse(MediaType.APPLICATION_OCTET_STREAM));
        if (!List.of("image/jpeg", "image/png", "image/webp").contains(type.toString())) type = MediaType.APPLICATION_OCTET_STREAM;
        return ResponseEntity.ok().contentType(Objects.requireNonNull(type))
                .header("X-Content-Type-Options", "nosniff")
                .body(new FileSystemResource(path));
    }

    private record TenantPhoto(String adminPath, byte[] websitePhoto, String websiteType) {}

    private void saveAdminTenantPhoto(long tenantId, String filePath) {
        jdbc.update(requireNonNull("""
                UPDATE tenant_profiles tp %s
                SET tp.profile_photo_url=?,tp.website_photo_admin_revision=wp.profile_photo_revision
                WHERE tp.tenant_id=?
                """.formatted(TENANT_PHOTO_JOIN)), filePath, tenantId);
    }

    @PostMapping(value = "/tenants/{tenantId}/photo", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional
    public Map<String, Object> uploadTenantPhoto(@PathVariable long tenantId, @RequestParam("file") MultipartFile file) {
        if (file == null || file.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose a photo to upload");
        if (file.getSize() > 5 * 1024 * 1024) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Profile photo must be 5 MB or smaller");
        String contentType;
        try { contentType = UploadValidation.imageMimeType(file); }
        catch (java.io.IOException ex) { throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Could not read uploaded photo"); }
        if (!"image/jpeg".equals(contentType) && !"image/png".equals(contentType)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Profile photo must be a JPG or PNG image");
        Integer exists = jdbc.queryForObject("SELECT COUNT(*) FROM tenant_profiles WHERE tenant_id=?", Integer.class, tenantId);
        if (exists == null || exists == 0) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Tenant was not found");
        String extension = "image/png".equals(contentType) ? ".png" : ".jpg";
        Path photoFolder = Paths.get(uploadDir).toAbsolutePath().normalize().resolve("tenant-photos").resolve(Long.toString(tenantId)).normalize();
        Path destination = photoFolder.resolve(UUID.randomUUID() + extension).normalize();
        try {
            Files.createDirectories(Objects.requireNonNull(photoFolder));
            file.transferTo(Objects.requireNonNull(destination));
            String relativePath = Path.of("tenant-photos", Long.toString(tenantId)).resolve(destination.getFileName()).toString().replace('\\', '/');
            saveAdminTenantPhoto(tenantId, relativePath);
            activityLog.record("tenant_photo_uploaded", "Tenant photo uploaded", "tenant", tenantId,
                    "Uploaded a profile photo for tenant #" + tenantId + ".");
            return Map.of("message", "Profile photo uploaded");
        } catch (Exception ex) {
            try { Files.deleteIfExists(destination); } catch (Exception ignored) { }
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "Profile photo upload failed");
        }
    }

    @DeleteMapping("/tenants/{tenantId}/photo")
    @Transactional
    public Map<String, Object> deleteTenantPhoto(@PathVariable long tenantId) {
        Map<String, Object> photo = jdbc.queryForList(requireNonNull("""
                SELECT tp.profile_photo_url AS filePath,%s AS activePhoto
                FROM tenant_profiles tp %s WHERE tp.tenant_id=? FOR UPDATE
                """.formatted(TENANT_PHOTO_REFERENCE, TENANT_PHOTO_JOIN)), tenantId)
                .stream().findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Tenant was not found"));
        if (blank((String) photo.get("activePhoto"))) {
            return Map.of("message", "Profile photo already removed");
        }

        Path path = safeUploadPath((String) photo.get("filePath"), "tenant-photos", tenantId);
        saveAdminTenantPhoto(tenantId, null);
        activityLog.record("tenant_photo_removed", "Tenant photo removed", "tenant", tenantId,
                "Removed the profile photo for tenant #" + tenantId + ".");
        if (path != null) {
            try {
                Files.deleteIfExists(path);
            } catch (java.io.IOException ex) {
                throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "Profile photo was unlinked but its file could not be removed");
            }
        }
        return Map.of("message", "Profile photo removed");
    }

    private BigDecimal lockedTenantBalance(long tenantId) {
        // Payment edits and voids lock the invoice too, so they cannot change the checked balance during the status check.
        jdbc.queryForList("""
                SELECT l.lease_id FROM leases l LEFT JOIN invoices i ON i.lease_id=l.lease_id
                WHERE l.tenant_id=? FOR UPDATE
                """, Long.class, tenantId);
        return nz(jdbc.queryForObject(
                "SELECT " + TENANT_BALANCE + " FROM tenant_profiles tp WHERE tp.tenant_id=?",
                BigDecimal.class, tenantId));
    }

    @PutMapping("/tenants/{tenantId}")
    @Transactional
    public Map<String, Object> updateTenant(@PathVariable long tenantId, @Valid @RequestBody TenantUpdate request) {
        if (blank(request.fullName())) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Full name is required");
        Map<String,Object> current;
        try {
            current = jdbc.queryForMap("""
                    SELECT tp.user_id AS userId,%s,wp.profile_email AS savedProfileEmail,
                           (tp.website_user_id IS NOT NULL OR u.password_hash IS NOT NULL OR u.google_subject IS NOT NULL) AS hasLogin,
                           tp.application_key AS applicationKey,tp.requested_room_id AS requestedRoomId,
                           tp.requested_start_date AS requestedStartDate,tp.requested_end_date AS requestedEndDate,
                           tp.gender,
                           tp.emergency_contact_name AS emergencyContactName,tp.emergency_contact_phone AS emergencyContactPhone,
                           tp.tenant_status AS status
                    FROM tenant_profiles tp JOIN users u ON u.user_id=tp.user_id %s WHERE tp.tenant_id=? FOR UPDATE
                    """.formatted(TENANT_CONTACT_FIELDS,TENANT_PHOTO_JOIN), tenantId);
        } catch (org.springframework.dao.EmptyResultDataAccessException ex) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Tenant was not found");
        }
        if ("active".equals(current.get("status")) && "inactive".equalsIgnoreCase(request.tenantStatus())) {
            BigDecimal balance = lockedTenantBalance(tenantId);
            if (balance.signum() > 0) {
                throw new ResponseStatusException(HttpStatus.CONFLICT,
                        "This tenant has an outstanding balance of PHP " + balance.toPlainString()
                                + ". Settle it before marking the tenant inactive.");
            }
        }
        long userId = ((Number) current.get("userId")).longValue();
        if (request.createLogin()) {
            if (Boolean.TRUE.equals(current.get("hasLogin")) || current.get("hasLogin") instanceof Number n && n.intValue() != 0)
                throw new ResponseStatusException(HttpStatus.CONFLICT, "This tenant already has a login account.");
            if (blank(request.username()) || request.username().strip().length() < 3 || blank(request.password())
                    || request.password().length() < 8 || request.password().getBytes(StandardCharsets.UTF_8).length > 72)
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter a username of at least 3 characters and a password of at least 8 characters and at most 72 bytes.");
            try {
                jdbc.update("UPDATE users SET username=?,password_hash=?,status='active' WHERE user_id=?",
                        request.username().strip(), passwordEncoder.encode(request.password()), userId);
            } catch (DuplicateKeyException ex) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "Username is already in use.");
            }
        }
        String email = blank(request.email()) ? null : request.email().trim().toLowerCase();
        if (email != null) {
            if (current.get("applicationKey") != null || current.get("savedProfileEmail") != null) {
                jdbc.update("UPDATE tenant_profiles SET contact_email=? WHERE tenant_id=?", email, tenantId);
            } else {
                Integer duplicate = jdbc.queryForObject("SELECT COUNT(*) FROM users WHERE email=? AND user_id<>?", Integer.class, email, userId);
                if (duplicate != null && duplicate > 0) throw new ResponseStatusException(HttpStatus.CONFLICT, "Email is already used by another account");
                jdbc.update("UPDATE users SET email=? WHERE user_id=?", email, userId);
            }
        }
        String tenantStatus = blank(request.tenantStatus()) ? "active" : request.tenantStatus().toLowerCase();
        if (!List.of("active", "inactive").contains(tenantStatus)
                && !("pending".equals(current.get("status")) && "pending".equals(tenantStatus))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid tenant status");
        }
        jdbc.update("""
                UPDATE tenant_profiles SET full_name=?,phone=?,address=?,gender=?,emergency_contact_name=?,emergency_contact_phone=?,tenant_status=?
                WHERE tenant_id=?
                """, request.fullName().trim(), nullIfBlank(request.phone()), nullIfBlank(request.address()),
                blank(request.gender()) ? null : request.gender().toLowerCase(), nullIfBlank(request.emergencyContactName()),
                nullIfBlank(request.emergencyContactPhone()), tenantStatus, tenantId);
        if (current.get("savedProfileEmail") != null) {
            jdbc.update("""
                    UPDATE users wp JOIN tenant_profiles tp ON wp.user_id=COALESCE(tp.website_user_id,tp.user_id)
                    SET wp.full_name=tp.full_name,wp.profile_phone=tp.phone,wp.profile_address=tp.address,
                        wp.profile_email=COALESCE(?,wp.profile_email)
                    WHERE tp.tenant_id=?
                    """, email, tenantId);
        }
        if ("inactive".equals(tenantStatus)) {
            endActiveLeasesAndReleaseRooms(tenantId);
        }
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("message", "Tenant updated");
        response.put("tenantId", tenantId);
        if ("pending".equals(current.get("status")) && current.get("applicationKey") != null) {
            if (!"pending".equals(tenantStatus)) {
                jdbc.update("UPDATE tenant_profiles SET application_unread=FALSE WHERE tenant_id=?", tenantId);
            }
            LocalDate start = request.requestedStartDate();
            LocalDate end = request.requestedEndDate();
            if (start == null && end == null) {
                start = current.get("requestedStartDate") instanceof java.sql.Date date ? date.toLocalDate() : null;
                end = current.get("requestedEndDate") instanceof java.sql.Date date ? date.toLocalDate() : null;
            } else {
                if (start == null || (end != null && end.isBefore(start))) {
                    throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter a lease start date and an end date on or after it if applicable.");
                }
                jdbc.update("UPDATE tenant_profiles SET requested_start_date=?,requested_end_date=? WHERE tenant_id=?",
                        start, end, tenantId);
            }
            if ("active".equals(tenantStatus)) {
                if (!(current.get("requestedRoomId") instanceof Number roomId)) {
                    throw new ResponseStatusException(HttpStatus.CONFLICT, "The requested room is no longer available.");
                }
                if (start == null) {
                    throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter a lease start date before activating this application.");
                }
                requireTenantWithoutActiveLease(tenantId, null);
                Map<String, Object> created = createInitialLease(tenantId,
                        new InitialLeaseInput(roomId.longValue(), start, end, false, false, null));
                jdbc.update("UPDATE leases SET application_unread=TRUE WHERE lease_id=?", created.get("leaseId"));
                response.putAll(created);
            }
        }
        List<Map<String,Object>> previousSocial = jdbc.queryForList("""
                SELECT platform,account_name AS accountName,profile_url AS profileUrl FROM tenant_social_accounts
                WHERE tenant_id=? ORDER BY platform,account_name,profile_url
                """, tenantId);
        jdbc.update("DELETE FROM tenant_social_accounts WHERE tenant_id=?", tenantId);
        if (request.socialAccounts() != null) {
            for (SocialAccountInput social : request.socialAccounts()) {
                if (social != null && !blank(social.platform())) jdbc.update(
                        "INSERT INTO tenant_social_accounts (tenant_id,platform,account_name,profile_url) VALUES (?,?,?,?)",
                        tenantId, social.platform().trim().toLowerCase(), nullIfBlank(social.accountName()), nullIfBlank(social.profileUrl()));
            }
        }
        List<String> sections = new java.util.ArrayList<>();
        addChangedSection(sections, "Profile Details", current, "fullName", request.fullName().trim(),
                "email", email == null ? current.get("email") : email,
                "gender", blank(request.gender()) ? null : request.gender().toLowerCase());
        addChangedSection(sections, "Contact Info", current, "phone", nullIfBlank(request.phone()),
                "address", nullIfBlank(request.address()), "emergencyContactName", nullIfBlank(request.emergencyContactName()),
                "emergencyContactPhone", nullIfBlank(request.emergencyContactPhone()));
        if ("pending".equals(current.get("status")) && current.get("applicationKey") != null
                && (request.requestedStartDate() != null || request.requestedEndDate() != null)) {
            addChangedSection(sections, "Requested Lease", current, "requestedStartDate", request.requestedStartDate(),
                    "requestedEndDate", request.requestedEndDate());
        }
        if (request.createLogin()) sections.add("Tenant Login Account: created.");
        if (!tenantStatus.equals(current.get("status"))) {
            sections.add("Status changed from " + current.get("status") + " to " + tenantStatus + ".");
        }
        List<Map<String,Object>> nextSocial = jdbc.queryForList("""
                SELECT platform,account_name AS accountName,profile_url AS profileUrl FROM tenant_social_accounts
                WHERE tenant_id=? ORDER BY platform,account_name,profile_url
                """, tenantId);
        if (!previousSocial.equals(nextSocial)) sections.add("Social Accounts: updated account list.");
        activityLog.record("tenant_updated", "Tenant updated", "tenant", tenantId,
                "Tenant #%d (%s). %s".formatted(tenantId, request.fullName().trim(),
                        sections.isEmpty() ? "No fields changed." : String.join(" ", sections)));
        return response;
    }

    @DeleteMapping("/tenants/{tenantId}")
    @Transactional
    public Map<String, Object> deactivateTenant(@PathVariable long tenantId) {
        Map<String, Object> tenant;
        try {
            tenant = jdbc.queryForMap(
                    "SELECT user_id AS userId,full_name AS fullName FROM tenant_profiles WHERE tenant_id=? AND is_deleted=FALSE FOR UPDATE",
                    tenantId);
        } catch (org.springframework.dao.EmptyResultDataAccessException ex) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Tenant was not found");
        }

        Long userId = ((Number) tenant.get("userId")).longValue();
        BigDecimal balance = lockedTenantBalance(tenantId);
        if (balance.signum() > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "This tenant has an outstanding balance of ₱" + balance.toPlainString() + ". Settle it before deleting the tenant.");
        }

        // Keep the tenant and their login, while marking the tenant record as
        // deleted. Leases and all billing/payment/proof history stay linked.
        jdbc.update("""
                UPDATE tenant_profiles
                SET tenant_status=CASE WHEN tenant_status='pending' AND requested_room_id IS NOT NULL
                                       THEN tenant_status ELSE 'inactive' END,
                    is_deleted=TRUE
                WHERE tenant_id=?
                """, tenantId);
        endActiveLeasesAndReleaseRooms(tenantId);
        jdbc.update("UPDATE users SET status='active' WHERE user_id=?", userId);
        activityLog.record("tenant_deleted", "Tenant deleted", "tenant", tenantId,
                "Marked tenant #%d (%s) as deleted and ended any active leases.".formatted(tenantId, tenant.get("fullName")));
        return Map.of("message", "Tenant marked deleted; account and financial history retained");
    }

    private void endActiveLeasesAndReleaseRooms(long tenantId) {
        jdbc.update("""
                UPDATE leases
                SET lease_status='ended',
                    end_date=CASE WHEN end_date IS NULL OR end_date>CURRENT_DATE THEN CURRENT_DATE ELSE end_date END
                WHERE tenant_id=? AND lease_status='active'
                """, tenantId);
        List<Map<String,Object>> endedLeases = jdbc.queryForList("""
                SELECT lease_id AS id,start_date AS startDate,end_date AS endDate
                FROM leases WHERE tenant_id=? AND lease_status='ended'
                """, tenantId);
        for (Map<String,Object> lease : endedLeases) {
            java.sql.Date endDate = (java.sql.Date)lease.get("endDate");
            syncBillingCoverageWithLease(((Number)lease.get("id")).longValue(),
                    ((java.sql.Date)lease.get("startDate")).toLocalDate(),
                    endDate==null?null:endDate.toLocalDate());
        }
        jdbc.update("""
                UPDATE rooms AS r
                SET status='available'
                WHERE r.status='occupied' AND r.room_id IN (SELECT l.room_id FROM leases l WHERE l.tenant_id=?)
                  AND NOT EXISTS (
                      SELECT 1 FROM leases active_lease
                      WHERE active_lease.room_id=r.room_id AND active_lease.lease_status='active' AND active_lease.is_deleted=FALSE
                  )
                """, tenantId);
    }

    private Map<String, Object> createInitialLease(long tenantId, InitialLeaseInput input) {
        if (input.roomId() == null || input.moveInDate() == null)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose a room and move-in date for the initial lease");
        if (input.endDate() != null && input.endDate().isBefore(input.moveInDate()))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Lease end date must be on or after the move-in date");
        Map<String, Object> room = lockRoomWithLeaseSlot(input.roomId(), null);
        BigDecimal rent = ((BigDecimal) room.get("rate")).divide(BigDecimal.valueOf(((Number) room.get("capacity")).longValue()), 2, RoundingMode.HALF_UP);
        BigDecimal deposit = input.addSecurityDeposit() ? rent : BigDecimal.ZERO;
        KeyHolder bookingKey = new GeneratedKeyHolder();
        jdbc.update(connection -> {
            var ps = connection.prepareStatement("INSERT INTO bookings (tenant_id,room_id,requested_move_in,requested_move_out,quoted_monthly_rate,status) VALUES (?,?,?,?,?,'converted')", Statement.RETURN_GENERATED_KEYS);
            ps.setLong(1, tenantId); ps.setLong(2, input.roomId()); ps.setDate(3, java.sql.Date.valueOf(input.moveInDate()));
            if (input.endDate() == null) ps.setNull(4, Types.DATE); else ps.setDate(4, java.sql.Date.valueOf(input.endDate()));
            ps.setBigDecimal(5, rent); return ps;
        }, bookingKey);
        KeyHolder leaseKey = new GeneratedKeyHolder();
        jdbc.update(connection -> {
            var ps = connection.prepareStatement("INSERT INTO leases (booking_id,tenant_id,room_id,start_date,end_date,monthly_rent,deposit_amount,monthly_due_day,lease_status,terms) VALUES (?,?,?,?,?,?,?,?,'active',?)", Statement.RETURN_GENERATED_KEYS);
            ps.setLong(1, generatedId(bookingKey)); ps.setLong(2, tenantId); ps.setLong(3, input.roomId());
            ps.setDate(4, java.sql.Date.valueOf(input.moveInDate()));
            if (input.endDate() == null) ps.setNull(5, Types.DATE); else ps.setDate(5, java.sql.Date.valueOf(input.endDate()));
            ps.setBigDecimal(6, rent); ps.setBigDecimal(7, deposit); ps.setInt(8, input.moveInDate().getDayOfMonth()); ps.setString(9, input.notes());
            return ps;
        }, leaseKey);
        long leaseId = generatedId(leaseKey);
        jdbc.update("UPDATE rooms SET status='occupied' WHERE room_id=?", input.roomId());
        activityLog.record("lease_created", "Lease created", "lease", leaseId,
                "Created initial lease #%d for tenant #%d in room #%d, starting %s at ₱%s per month."
                        .formatted(leaseId, tenantId, input.roomId(), input.moveInDate(), rent.toPlainString()));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("leaseId", leaseId);
        if (input.generateBilling()) {
            String invoiceNumber = "BILL-" + YearMonth.from(input.moveInDate()).toString().replace("-", "") + "-" + randomHex(3).toUpperCase();
            BillingCoverage coverage = monthlyBillingCoverage(input.moveInDate(), input.endDate(),
                    YearMonth.from(input.moveInDate()));
            KeyHolder invoiceKey = new GeneratedKeyHolder();
            jdbc.update(connection -> {
                var ps=connection.prepareStatement("INSERT INTO invoices (lease_id,invoice_number,invoice_type,billing_period_start,billing_period_end,amount_due,due_date,status) VALUES (?,?, 'rent',?,?,?,?, 'unpaid')",Statement.RETURN_GENERATED_KEYS);
                ps.setLong(1,leaseId);ps.setString(2,invoiceNumber);ps.setDate(3,java.sql.Date.valueOf(coverage.start()));
                ps.setDate(4,java.sql.Date.valueOf(coverage.end()));
                ps.setBigDecimal(5,rent.add(deposit));ps.setDate(6,java.sql.Date.valueOf(input.moveInDate()));return ps;
            },invoiceKey);
            long invoiceId = generatedId(invoiceKey);
            if(deposit.signum()>0)jdbc.update("INSERT INTO invoice_charges (invoice_id,description,charge_type,amount) VALUES (?,?, 'security_deposit',?)",invoiceId,"Security Deposit",deposit);
            logBillingCreated(invoiceId, invoiceNumber, leaseId, rent.add(deposit));
            result.put("invoiceNumber", invoiceNumber);
        }
        return result;
    }

    @GetMapping("/rooms")
    public List<Map<String, Object>> rooms() {
        List<Map<String, Object>> rooms = jdbc.queryForList("""
                SELECT r.room_id AS id, r.room_code AS roomCode, r.room_number AS roomNumber,
                       r.building, r.name, r.category, COALESCE(r.capacity,rt.capacity) AS capacity,
                       COALESCE(r.monthly_rate,rt.base_monthly_rate) AS monthlyRate, LOWER(TRIM(r.status)) AS status,
                       r.is_published AS isPublished,r.public_summary AS publicSummary,r.notes AS description,
                       r.rooms_left_override AS roomsLeftOverride,r.sort_order AS sortOrder,
                       (SELECT rp.image_url FROM room_photos rp WHERE rp.room_id=r.room_id AND rp.is_primary=TRUE ORDER BY rp.photo_id LIMIT 1) AS primaryImage,
                       (SELECT rp.photo_id FROM room_photos rp WHERE rp.room_id=r.room_id AND rp.is_primary=TRUE ORDER BY rp.photo_id LIMIT 1) AS primaryImageId,
                       (SELECT rp.show_in_gallery FROM room_photos rp WHERE rp.room_id=r.room_id AND rp.is_primary=TRUE ORDER BY rp.photo_id LIMIT 1) AS showInGallery,
                       (SELECT rp.gallery_title FROM room_photos rp WHERE rp.room_id=r.room_id AND rp.is_primary=TRUE ORDER BY rp.photo_id LIMIT 1) AS galleryTitle,
                       (SELECT rp.gallery_description FROM room_photos rp WHERE rp.room_id=r.room_id AND rp.is_primary=TRUE ORDER BY rp.photo_id LIMIT 1) AS galleryDescription,
                       (SELECT COUNT(*) FROM room_photos rp WHERE rp.room_id=r.room_id AND rp.is_primary=FALSE) AS additionalImageCount,
                       (SELECT COUNT(*) FROM leases l WHERE l.room_id=r.room_id AND l.lease_status='active' AND l.is_deleted=FALSE) AS occupants,
                       (SELECT COUNT(*) FROM tenant_profiles applicant
                        WHERE applicant.requested_room_id=r.room_id AND applicant.tenant_status='pending'
                          AND applicant.is_deleted=FALSE AND applicant.application_key IS NOT NULL) AS pendingApplications,
                       (SELECT tp.full_name FROM leases l JOIN tenant_profiles tp ON tp.tenant_id=l.tenant_id WHERE l.room_id=r.room_id AND l.lease_status='active' AND l.is_deleted=FALSE ORDER BY l.start_date DESC,l.lease_id DESC LIMIT 1) AS tenantName
                FROM rooms r JOIN room_types rt ON rt.room_type_id=r.room_type_id
                ORDER BY r.sort_order,r.room_code
                """);
        Map<Long, List<Map<String, Object>>> applicantsByRoom = new java.util.HashMap<>();
        for (Map<String, Object> applicant : jdbc.queryForList("""
                SELECT requested_room_id AS roomId,tenant_id AS id,full_name AS name
                FROM tenant_profiles
                WHERE requested_room_id IS NOT NULL AND tenant_status='pending'
                  AND is_deleted=FALSE AND application_key IS NOT NULL
                ORDER BY created_at,tenant_id
                """)) {
            long roomId = ((Number) applicant.remove("roomId")).longValue();
            applicantsByRoom.computeIfAbsent(roomId, ignored -> new java.util.ArrayList<>()).add(applicant);
        }
        for (Map<String, Object> room : rooms) {
            room.put("pendingApplicants", applicantsByRoom.getOrDefault(
                    ((Number) room.get("id")).longValue(), List.of()));
        }
        return rooms;
    }

    @GetMapping("/rooms/{roomId}")
    public Map<String,Object> roomDetails(@PathVariable long roomId) {
        Map<String,Object> room;
        try {
            room=jdbc.queryForMap("""
                    SELECT r.room_id AS id,r.room_code AS roomCode,r.room_number AS roomNumber,r.building,r.name,r.category,r.floor,
                           COALESCE(r.capacity,rt.capacity) AS capacity,COALESCE(r.monthly_rate,rt.base_monthly_rate) AS monthlyRate,
                           r.status,r.is_published AS isPublished,r.public_summary AS publicSummary,r.notes AS description,
                           r.rooms_left_override AS roomsLeftOverride,r.sort_order AS sortOrder,
                           (SELECT rp.image_url FROM room_photos rp WHERE rp.room_id=r.room_id AND rp.is_primary=TRUE ORDER BY rp.photo_id LIMIT 1) AS primaryImage,
                           (SELECT rp.photo_id FROM room_photos rp WHERE rp.room_id=r.room_id AND rp.is_primary=TRUE ORDER BY rp.photo_id LIMIT 1) AS primaryImageId,
                           (SELECT rp.show_in_gallery FROM room_photos rp WHERE rp.room_id=r.room_id AND rp.is_primary=TRUE ORDER BY rp.photo_id LIMIT 1) AS showInGallery,
                           (SELECT rp.gallery_title FROM room_photos rp WHERE rp.room_id=r.room_id AND rp.is_primary=TRUE ORDER BY rp.photo_id LIMIT 1) AS galleryTitle,
                           (SELECT rp.gallery_description FROM room_photos rp WHERE rp.room_id=r.room_id AND rp.is_primary=TRUE ORDER BY rp.photo_id LIMIT 1) AS galleryDescription,
                           (SELECT COUNT(*) FROM leases l WHERE l.room_id=r.room_id AND l.lease_status='active' AND l.is_deleted=FALSE) AS occupants
                    FROM rooms r JOIN room_types rt ON rt.room_type_id=r.room_type_id WHERE r.room_id=?
                    """,roomId);
        } catch(org.springframework.dao.EmptyResultDataAccessException e) { throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Room not found"); }
        room.put("photos",jdbc.queryForList("SELECT photo_id AS id,image_url AS imageUrl,is_primary AS isPrimary,sort_order AS sortOrder FROM room_photos WHERE room_id=? ORDER BY is_primary DESC,sort_order,photo_id",roomId));
        room.put("occupantsList",jdbc.queryForList("""
                SELECT tp.tenant_id AS tenantId,tp.full_name AS tenantName,l.lease_id AS leaseId,
                       l.start_date AS leaseStart,
                       EXISTS(SELECT 1 FROM invoices i JOIN leases billed ON billed.lease_id=i.lease_id
                              WHERE billed.tenant_id=tp.tenant_id AND i.is_deleted=FALSE
                                AND i.status='partially_paid') AS hasPartiallyPaidBilling
                FROM leases l JOIN tenant_profiles tp ON tp.tenant_id=l.tenant_id
                WHERE l.room_id=? AND l.lease_status='active' AND l.is_deleted=FALSE
                ORDER BY l.start_date DESC
                """,roomId));
        room.put("leases",jdbc.queryForList("SELECT l.lease_id AS id,CONCAT(DATE_FORMAT(l.start_date,'%Y%m'),'-',LPAD(l.lease_id,5,'0')) AS leaseNumber,tp.tenant_id AS tenantId,tp.full_name AS tenantName,l.start_date AS startDate,l.end_date AS endDate,l.monthly_rent AS monthlyRent,l.lease_status AS status FROM leases l JOIN tenant_profiles tp ON tp.tenant_id=l.tenant_id WHERE l.room_id=? ORDER BY l.start_date DESC",roomId));
        return room;
    }

    @DeleteMapping("/rooms/{roomId}/occupants/{tenantId}")
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Map<String, Object> removeRoomOccupant(@PathVariable long roomId, @PathVariable long tenantId) {
        Map<String, Object> tenant;
        try {
            tenant = jdbc.queryForMap("""
                    SELECT tp.full_name AS tenantName,l.lease_id AS leaseId,%s AS roomName
                    FROM tenant_profiles tp JOIN leases l ON l.tenant_id=tp.tenant_id
                    JOIN rooms r ON r.room_id=l.room_id
                    WHERE tp.tenant_id=? AND l.room_id=? AND l.lease_status='active'
                      AND l.is_deleted=FALSE AND tp.is_deleted=FALSE
                    FOR UPDATE
                    """.formatted(ROOM_DISPLAY_NAME), tenantId, roomId);
        } catch (org.springframework.dao.EmptyResultDataAccessException ex) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "This tenant is no longer an occupant of the room.");
        }
        Integer partial = jdbc.queryForObject("""
                SELECT COUNT(*) FROM invoices i JOIN leases l ON l.lease_id=i.lease_id
                WHERE l.tenant_id=? AND i.is_deleted=FALSE AND i.status='partially_paid'
                """, Integer.class, tenantId);
        if (partial != null && partial > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "This tenant has a partially paid billing. Resolve it before removing the occupant.");
        }
        archiveLease(((Number) tenant.get("leaseId")).longValue(), true);
        jdbc.update("""
                UPDATE tenant_profiles SET tenant_status='inactive',application_unread=FALSE WHERE tenant_id=?
                """, tenantId);
        activityLog.record("tenant_updated", "Tenant marked inactive", "tenant", tenantId,
                "Removed %s from %s and moved the tenant to Inactive.".formatted(tenant.get("tenantName"), tenant.get("roomName")));
        return Map.of("message", "Occupant removed, active lease archived, and tenant marked inactive.");
    }

    @PostMapping("/rooms")
    @Transactional(isolation = Isolation.REPEATABLE_READ)
    public Map<String, Object> createRoom(@Valid @RequestBody RoomCreate request) {
        if (blank(request.roomCode()) || request.capacity() == null || request.monthlyRate() == null)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Room code, capacity, and monthly rate are required");
        String roomNumber = request.roomNumber().strip();
        if (!jdbc.queryForList("SELECT room_id FROM rooms WHERE TRIM(room_number)=? LIMIT 1 FOR UPDATE",
                Long.class, roomNumber).isEmpty()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "Room No. " + roomNumber + " already exists. Enter a different room number.");
        }
        long typeId;
        if (request.roomTypeId() != null) {
            typeId = request.roomTypeId();
        } else {
            String typeName = !blank(request.category()) ? request.category() : request.name();
            if (blank(typeName)) typeName = "Standard room";
            KeyHolder typeKey = new GeneratedKeyHolder();
            final String finalTypeName = typeName;
            jdbc.update(connection -> {
                var ps = connection.prepareStatement("INSERT INTO room_types (name,description,capacity,base_monthly_rate,is_published) VALUES (?,?,?,?,?)", Statement.RETURN_GENERATED_KEYS);
                ps.setString(1, finalTypeName); ps.setString(2, request.publicSummary());
                ps.setInt(3, request.capacity()); ps.setBigDecimal(4, request.monthlyRate());
                ps.setBoolean(5, request.isPublished()); return ps;
            }, typeKey);
            typeId = generatedId(typeKey);
        }
        String status = blank(request.status()) ? "available" : request.status().toLowerCase();
        if (!List.of("available", "reserved", "maintenance").contains(status))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "A new room cannot be occupied before a lease is assigned.");
        KeyHolder roomKey = new GeneratedKeyHolder();
        long finalTypeId = typeId;
        try {
            jdbc.update(connection -> {
                var ps = connection.prepareStatement("""
                        INSERT INTO rooms (room_type_id,room_code,room_number,building,name,category,capacity,monthly_rate,floor,status,is_published,public_summary,notes,rooms_left_override,sort_order)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                        """, Statement.RETURN_GENERATED_KEYS);
                ps.setLong(1, finalTypeId); ps.setString(2, request.roomCode()); ps.setString(3, roomNumber);
                ps.setString(4, request.building()); ps.setString(5, request.name()); ps.setString(6, request.category());
                ps.setInt(7, request.capacity()); ps.setBigDecimal(8, request.monthlyRate()); ps.setString(9, request.floor());
                ps.setString(10, status); ps.setBoolean(11, request.isPublished()); ps.setString(12, request.publicSummary());
                ps.setString(13, request.description());
                if (request.roomsLeftOverride()==null) ps.setNull(14, Types.SMALLINT); else ps.setInt(14, request.roomsLeftOverride());
                ps.setInt(15, request.sortOrder()==null?0:request.sortOrder());
                return ps;
            }, roomKey);
        } catch (DuplicateKeyException e) {
            throw roomIdentityConflict(e);
        } catch (PessimisticLockingFailureException e) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Another room is being saved. Try again.", e);
        }
        long roomId=generatedId(roomKey);
        saveRoomPhotos(roomId,request);
        activityLog.record("room_created", "Room created", "room", roomId,
                "Created room #%d (%s) for %d tenants at ₱%s per month.".formatted(
                        roomId, request.roomCode(), request.capacity(), request.monthlyRate().toPlainString()));
        return Map.of("roomId", roomId);
    }

    @PutMapping("/rooms/{roomId}")
    @Transactional
    public Map<String,Object> updateRoom(@PathVariable long roomId,@Valid @RequestBody RoomCreate request) {
        if (blank(request.roomCode()) || request.capacity()==null || request.monthlyRate()==null)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Room code, capacity, and monthly rate are required");
        Map<String,Object> current;
        try { current=jdbc.queryForMap("""
                SELECT r.room_type_id,r.room_code AS roomCode,r.room_number AS roomNumber,r.building,r.name,r.category,r.floor,
                       COALESCE(r.capacity,rt.capacity) AS capacity,COALESCE(r.monthly_rate,rt.base_monthly_rate) AS monthlyRate,
                       r.status,r.is_published AS published,r.public_summary AS publicSummary,r.notes AS description,
                       r.rooms_left_override AS roomsLeft,r.sort_order AS sortOrder
                FROM rooms r JOIN room_types rt ON rt.room_type_id=r.room_type_id
                WHERE r.room_id=? FOR UPDATE
                """,roomId); }
        catch (org.springframework.dao.EmptyResultDataAccessException e) { throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Room not found"); }
        long typeId=request.roomTypeId()==null?((Number)current.get("room_type_id")).longValue():request.roomTypeId();
        BigDecimal monthlyRate = request.monthlyRate().setScale(2, RoundingMode.HALF_UP);
        BigDecimal previousRate = (BigDecimal) current.get("monthlyRate");
        try {
            jdbc.update("UPDATE rooms SET room_type_id=?,room_code=?,room_number=?,building=?,name=?,category=?,capacity=?,monthly_rate=?,floor=?,status=?,is_published=?,public_summary=?,notes=?,rooms_left_override=?,sort_order=? WHERE room_id=?",
                    typeId,request.roomCode(),request.roomNumber(),request.building(),request.name(),request.category(),request.capacity(),monthlyRate,request.floor(),blank(request.status())?"available":request.status().toLowerCase(),request.isPublished(),Objects.toString(request.publicSummary(), ""),Objects.toString(request.description(), ""),request.roomsLeftOverride(),request.sortOrder()==null?0:request.sortOrder(),roomId);
        } catch (DuplicateKeyException e) {
            throw roomIdentityConflict(e);
        }
        boolean rateChanged = monthlyRate.compareTo(previousRate) != 0;
        if (rateChanged) {
            updateRoomLeaseRent(roomId, monthlyRate.divide(BigDecimal.valueOf(request.capacity()), 2, RoundingMode.HALF_UP));
        }
        saveRoomPhotos(roomId,request);
        String changed = changedFields(current,
                "roomCode", request.roomCode(), "roomNumber", request.roomNumber(), "building", request.building(),
                "name", request.name(), "category", request.category(), "floor", request.floor(), "capacity", request.capacity(),
                "monthlyRate", monthlyRate, "status", request.status().toLowerCase(Locale.ROOT), "published", request.isPublished(),
                "publicSummary", request.publicSummary(), "description", request.description(), "roomsLeft", request.roomsLeftOverride(),
                "sortOrder", request.sortOrder() == null ? 0 : request.sortOrder());
        activityLog.record("room_updated", "Room updated", "room", roomId,
                "Saved room #%d (%s).%s%s".formatted(roomId, request.roomCode(), changed,
                        rateChanged ? " Monthly rate changed from ₱%s to ₱%s. Recalculated rent balances and existing security deposits on active leases."
                                .formatted(previousRate.toPlainString(), monthlyRate.toPlainString()) : ""));
        return Map.of("roomId",roomId);
    }

    private ResponseStatusException roomIdentityConflict(DuplicateKeyException cause) {
        String detail = cause.getMostSpecificCause().getMessage();
        boolean legacyRoomCodeIndex = detail != null
                && (detail.endsWith("for key 'rooms.room_code'") || detail.endsWith("for key 'room_code'"));
        String message = legacyRoomCodeIndex
                ? "Run the room identity database upgrade to reuse a room code."
                : "A room with the same code, number, building, name, and category already exists. Change at least one of these fields.";
        return new ResponseStatusException(HttpStatus.CONFLICT, message, cause);
    }

    private void updateRoomLeaseRent(long roomId, BigDecimal newRent) {
        List<Map<String,Object>> leases = jdbc.queryForList("""
                SELECT lease_id AS id,deposit_amount AS deposit FROM leases
                WHERE room_id=? AND lease_status='active' AND is_deleted=FALSE ORDER BY lease_id FOR UPDATE
                """, roomId);
        for (Map<String,Object> lease : leases) {
            long leaseId = ((Number) lease.get("id")).longValue();
            BigDecimal leaseDeposit = (BigDecimal) lease.get("deposit");
            // Freeze any inferred deposit before changing rent, including on paid move-in bills.
            List<Map<String,Object>> invoices = jdbc.queryForList(requireNonNull("""
                    SELECT i.invoice_id AS id,i.invoice_type AS type,i.amount_due AS total,i.status,
                           COALESCE((SELECT SUM(p.amount) FROM payments p
                                     WHERE p.invoice_id=i.invoice_id AND p.status='confirmed'),0) AS paid,
                           %s AS charges,%s AS legacyDeposit,%s AS itemizedDeposit,
                           CASE WHEN %s THEN 1 ELSE 0 END AS legacyCandidate,%s AS savedLegacyDeposit
                    FROM invoices i JOIN leases l ON l.lease_id=i.lease_id
                    WHERE i.lease_id=? AND i.is_deleted=FALSE AND i.status<>'void'
                      AND (i.invoice_type='rent' OR %s IS NOT NULL)
                    ORDER BY i.invoice_id FOR UPDATE
                    """.formatted(BILLED_CHARGES, BILLED_LEGACY_DEPOSIT, ITEMIZED_DEPOSIT,
                            LEGACY_DEPOSIT_CANDIDATE, SAVED_LEGACY_DEPOSIT, ITEMIZED_DEPOSIT)), leaseId);
            Map<String,Object> depositBill = invoices.stream()
                    .filter(invoice -> invoice.get("itemizedDeposit") != null).findFirst()
                    .orElseGet(() -> invoices.stream()
                            .filter(invoice -> ((BigDecimal) invoice.get("legacyDeposit")).signum() > 0)
                            .findFirst().orElse(null));
            for (Map<String,Object> invoice : invoices) {
                long invoiceId = ((Number) invoice.get("id")).longValue();
                BigDecimal legacyDeposit = (BigDecimal) invoice.get("legacyDeposit");
                if (((Number) invoice.get("legacyCandidate")).intValue() != 0 && invoice.get("savedLegacyDeposit") == null) {
                    saveLegacyDeposit(invoiceId, legacyDeposit);
                }
                String status = (String) invoice.get("status");
                BigDecimal previousTotal = (BigDecimal) invoice.get("total");
                BigDecimal paid = (BigDecimal) invoice.get("paid");
                BigDecimal extras = ((BigDecimal) invoice.get("charges")).add(legacyDeposit);
                boolean openRent = "rent".equals(invoice.get("type")) && !"paid".equals(status)
                        && (paid.signum() == 0 || previousTotal.compareTo(paid) > 0);
                BigDecimal total = openRent ? newRent.add(extras) : previousTotal;
                if (invoice == depositBill) {
                    BigDecimal previousDeposit = nz((BigDecimal) invoice.get("itemizedDeposit")).add(legacyDeposit);
                    if (previousDeposit.compareTo(newRent) != 0) {
                        repriceDepositCharges(invoiceId, newRent);
                        total = total.subtract(previousDeposit).add(newRent);
                        logDepositReprice(invoiceId, previousDeposit, newRent);
                    }
                } else if (openRent) {
                    total = total.max(paid);
                }
                if (total.compareTo(previousTotal) == 0) continue;
                String updatedStatus = paid.signum() > 0
                        ? (total.compareTo(paid) <= 0 ? "paid" : "partially_paid")
                        : ("overdue".equals(status) ? "overdue" : "unpaid");
                jdbc.update("UPDATE invoices SET amount_due=?,status=? WHERE invoice_id=?", total, updatedStatus, invoiceId);
                jdbc.update("INSERT INTO invoice_corrections (invoice_id,previous_total,corrected_total,reason) VALUES (?,?,?,?)",
                        invoiceId, previousTotal, total, "Room monthly rate updated");
            }
            BigDecimal updatedDeposit = depositBill != null || leaseDeposit.signum() > 0 ? newRent : leaseDeposit;
            jdbc.update("UPDATE leases SET monthly_rent=?,deposit_amount=? WHERE lease_id=?", newRent, updatedDeposit, leaseId);
        }
    }

    private void syncEditedLeaseBillings(long leaseId, LocalDate originalStartDate,
            BigDecimal previousRent, BigDecimal nextRent, BigDecimal previousDeposit, BigDecimal nextDeposit) {
        boolean rentChanged = previousRent.compareTo(nextRent) != 0;
        boolean depositChanged = previousDeposit.compareTo(nextDeposit) != 0;
        if (!rentChanged && !depositChanged) return;

        List<Map<String,Object>> invoices = jdbc.queryForList(requireNonNull("""
                SELECT i.invoice_id AS id,i.invoice_type AS type,i.billing_period_start AS periodStart,
                       i.amount_due AS total,i.status,
                       COALESCE((SELECT SUM(p.amount) FROM payments p
                                 WHERE p.invoice_id=i.invoice_id AND p.status='confirmed'),0) AS paid,
                       %s AS charges,%s AS legacyDeposit,%s AS itemizedDeposit,
                       CASE WHEN %s THEN 1 ELSE 0 END AS legacyCandidate,%s AS savedLegacyDeposit
                FROM invoices i JOIN leases l ON l.lease_id=i.lease_id
                WHERE i.lease_id=? AND i.is_deleted=FALSE AND i.status<>'void'
                  AND (i.invoice_type='rent' OR %s IS NOT NULL)
                ORDER BY i.invoice_id FOR UPDATE
                """.formatted(BILLED_CHARGES, BILLED_LEGACY_DEPOSIT, ITEMIZED_DEPOSIT,
                        LEGACY_DEPOSIT_CANDIDATE, SAVED_LEGACY_DEPOSIT, ITEMIZED_DEPOSIT)), leaseId);
        Map<String,Object> depositBill = invoices.stream()
                .filter(invoice -> invoice.get("itemizedDeposit") != null).findFirst()
                .orElseGet(() -> invoices.stream()
                        .filter(invoice -> ((BigDecimal) invoice.get("legacyDeposit")).signum() > 0).findFirst()
                        .orElseGet(() -> invoices.stream()
                                .filter(invoice -> "rent".equals(invoice.get("type"))
                                        && invoice.get("periodStart") instanceof java.sql.Date date
                                        && YearMonth.from(date.toLocalDate()).equals(YearMonth.from(originalStartDate)))
                                .findFirst().orElse(null)));

        for (Map<String,Object> invoice : invoices) {
            long invoiceId = ((Number) invoice.get("id")).longValue();
            BigDecimal legacyDeposit = (BigDecimal) invoice.get("legacyDeposit");
            if (((Number) invoice.get("legacyCandidate")).intValue() != 0
                    && invoice.get("savedLegacyDeposit") == null) saveLegacyDeposit(invoiceId, legacyDeposit);

            BigDecimal oldTotal = (BigDecimal) invoice.get("total");
            BigDecimal paid = (BigDecimal) invoice.get("paid");
            BigDecimal extras = ((BigDecimal) invoice.get("charges")).add(legacyDeposit);
            boolean openRent = rentChanged && "rent".equals(invoice.get("type"))
                    && !"paid".equals(invoice.get("status")) && paid.compareTo(oldTotal) < 0;
            BigDecimal nextTotal = openRent ? nextRent.add(extras) : oldTotal;

            if (depositChanged && invoice == depositBill) {
                BigDecimal billedDeposit = nz((BigDecimal) invoice.get("itemizedDeposit")).add(legacyDeposit);
                if (billedDeposit.compareTo(nextDeposit) != 0) {
                    if (nextDeposit.compareTo(billedDeposit) < 0) {
                        requireUnusedBillingDeposit(invoiceId);
                        List<Map<String,Object>> depositCharges = jdbc.queryForList("""
                                SELECT charge_id AS id FROM invoice_charges
                                WHERE invoice_id=? AND charge_type='security_deposit' ORDER BY charge_id FOR UPDATE
                                """, invoiceId);
                        addChargePaymentInfo(invoiceId, depositCharges);
                        BigDecimal allocated = depositCharges.stream()
                                .map(charge -> (BigDecimal) charge.get("paidAmount"))
                                .reduce(BigDecimal.ZERO, (subtotal, addend) -> subtotal.add(addend));
                        if (nextDeposit.compareTo(allocated) < 0)
                            throw new ResponseStatusException(HttpStatus.CONFLICT,
                                    "The security deposit cannot be reduced below its confirmed deposit payments.");
                    }
                    if (nextDeposit.signum() > 0 || invoice.get("itemizedDeposit") != null)
                        repriceDepositCharges(invoiceId, nextDeposit);
                    nextTotal = nextTotal.subtract(billedDeposit).add(nextDeposit);
                    logDepositReprice(invoiceId, billedDeposit, nextDeposit);
                }
            }
            if (nextTotal.compareTo(paid) < 0)
                throw new ResponseStatusException(HttpStatus.CONFLICT,
                        "Billing " + invoiceId + " cannot be reduced below its confirmed payments. Correct the billing first.");
            if (nextTotal.compareTo(oldTotal) == 0) continue;
            String nextStatus = paid.signum() > 0
                    ? (paid.compareTo(nextTotal) >= 0 ? "paid" : "partially_paid")
                    : "overdue".equals(invoice.get("status")) ? "overdue" : "unpaid";
            jdbc.update("UPDATE invoices SET amount_due=?,status=? WHERE invoice_id=?", nextTotal, nextStatus, invoiceId);
            jdbc.update("INSERT INTO invoice_corrections (invoice_id,previous_total,corrected_total,reason) VALUES (?,?,?,?)",
                    invoiceId, oldTotal, nextTotal, "Lease rent or security deposit updated");
        }
    }

    private void repriceDepositCharges(long invoiceId, BigDecimal newDeposit) {
        List<Map<String,Object>> charges = jdbc.queryForList("""
                SELECT charge_id AS id,amount FROM invoice_charges
                WHERE invoice_id=? AND charge_type='security_deposit' ORDER BY charge_id FOR UPDATE
                """, invoiceId);
        Long leaseId = jdbc.queryForObject("SELECT lease_id FROM invoices WHERE invoice_id=?", Long.class, invoiceId);
        BigDecimal priorItemized = charges.stream().map(charge -> (BigDecimal) charge.get("amount"))
                .reduce(BigDecimal.ZERO, (subtotal, addend) -> subtotal.add(addend));
        if (leaseId != null)
            requireBilledDepositNotBelowCredit(leaseId,
                    billedSecurityDepositForLease(leaseId).subtract(priorItemized).add(newDeposit));
        if (charges.isEmpty()) {
            insertBillingCharge(invoiceId, "Security Deposit", "security_deposit", newDeposit);
            return;
        }
        addChargePaymentInfo(invoiceId, charges);
        BigDecimal allocated = charges.stream().map(charge -> (BigDecimal) charge.get("paidAmount"))
                .reduce(BigDecimal.ZERO, (subtotal, addend) -> subtotal.add(addend));
        if (newDeposit.compareTo(allocated) < 0)
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "The security deposit cannot be reduced below its confirmed deposit payments.");
        for (int index = 1; index < charges.size(); index++) {
            Map<String,Object> charge = charges.get(index);
            jdbc.update("UPDATE invoice_charges SET amount=? WHERE charge_id=?", charge.get("paidAmount"), charge.get("id"));
        }
        jdbc.update("UPDATE invoice_charges SET amount=? WHERE charge_id=?",
                newDeposit.subtract(allocated).add((BigDecimal) charges.get(0).get("paidAmount")), charges.get(0).get("id"));
    }

    private void logDepositReprice(long invoiceId, BigDecimal previousDeposit, BigDecimal updatedDeposit) {
        activityLog.record("billing_deposit_changed", "Security deposit updated", "invoice", invoiceId,
                "Changed the billed security deposit on billing #%d from ₱%s to ₱%s."
                        .formatted(invoiceId, previousDeposit.toPlainString(), updatedDeposit.toPlainString()));
    }

    private void saveLegacyDeposit(long invoiceId, BigDecimal amount) {
        jdbc.update("""
                INSERT INTO audit_logs (action,entity_type,entity_id,details_json)
                VALUES ('billing_legacy_deposit','invoice',?,JSON_OBJECT('amount',CAST(? AS DECIMAL(12,2))))
                """, invoiceId, amount);
    }

    @DeleteMapping("/rooms/{roomId}")
    @Transactional
    public Map<String,Object> deleteRoom(@PathVariable long roomId) {
        Long leaseCount = jdbc.queryForObject("SELECT COUNT(*) FROM leases WHERE room_id=?",Long.class,roomId);
        if (leaseCount != null && leaseCount > 0)
            throw new ResponseStatusException(HttpStatus.CONFLICT,"This room has lease history and cannot be deleted.");
        if (!jdbc.queryForList("SELECT room_id FROM rooms WHERE room_id=? FOR UPDATE", Long.class, roomId).isEmpty()) {
            activityLog.record("room_deleted", "Room deleted", "room", roomId, "Deleted room #" + roomId + ".");
            jdbc.update("DELETE FROM rooms WHERE room_id=?", roomId);
        }
        return Map.of("deleted",true);
    }

    private void saveRoomPhotos(long roomId,RoomCreate request) {
        String primaryImage = nullIfBlank(request.primaryImage());
        if (primaryImage != null || request.showInGallery() != null) {
            Long photoId=jdbc.query("SELECT photo_id FROM room_photos WHERE room_id=? AND is_primary=TRUE ORDER BY photo_id LIMIT 1",rs->rs.next()?rs.getLong(1):null,roomId);
            if (photoId != null) {
                jdbc.update("""
                        UPDATE room_photos SET image_url=COALESCE(?,image_url),
                            show_in_gallery=COALESCE(?,show_in_gallery),
                            gallery_title=COALESCE(?,gallery_title),gallery_description=COALESCE(?,gallery_description)
                        WHERE photo_id=?
                        """, primaryImage, request.showInGallery(), request.galleryTitle(), request.galleryDescription(), photoId);
            } else if (primaryImage != null) {
                jdbc.update("""
                        INSERT INTO room_photos (room_id,image_url,is_primary,show_in_gallery,gallery_title,gallery_description,sort_order)
                        VALUES (?,?,TRUE,?,?,?,0)
                        """, roomId, primaryImage, Boolean.TRUE.equals(request.showInGallery()), request.galleryTitle(), request.galleryDescription());
            }
        }
        if (request.additionalImages()!=null) {
            jdbc.update("DELETE FROM room_photos WHERE room_id=? AND is_primary=FALSE",roomId);
            int order=0; for(String image:request.additionalImages()) if(!blank(image)) jdbc.update("INSERT INTO room_photos (room_id,image_url,is_primary,sort_order) VALUES (?,?,FALSE,?)",roomId,image,order++);
        }
    }

    @PostMapping(value="/rooms/{roomId}/photos",consumes=MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional
    public Map<String,Object> uploadRoomPhoto(@PathVariable long roomId,@RequestParam("file") MultipartFile file,
            @RequestParam(defaultValue="false") boolean primary, @RequestParam(required=false) Boolean showInGallery) {
        if(file==null||file.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Choose an image to upload");
        if(file.getSize()>8*1024*1024) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Room images must be 8 MB or smaller");
        String imageMime;
        try { imageMime = UploadValidation.imageMimeType(file); }
        catch (java.io.IOException ex) { throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Could not read uploaded image"); }
        if(imageMime==null) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Room images must be JPG, PNG, or WebP files");
        try {
            jdbc.queryForObject("SELECT room_id FROM rooms WHERE room_id=? FOR UPDATE", Long.class, roomId);
        } catch (org.springframework.dao.EmptyResultDataAccessException e) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Room not found");
        }
        String ext=switch(imageMime) { case "image/png" -> "png"; case "image/webp" -> "webp"; default -> "jpg"; };
        Path folder=Paths.get(uploadDir).toAbsolutePath().normalize().resolve("room-images").resolve(Long.toString(roomId)).normalize();
        Path target=folder.resolve(UUID.randomUUID()+"."+ext.replaceAll("[^a-zA-Z0-9]", "")).normalize();
        if(!target.startsWith(folder)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid image name");
        try { Files.createDirectories(folder); file.transferTo(target);
            String relative=Path.of("room-images", Long.toString(roomId)).resolve(target.getFileName()).toString().replace('\\','/');
            if (primary) {
                int replaced = jdbc.update("""
                        UPDATE room_photos SET image_url=?,show_in_gallery=COALESCE(?,show_in_gallery)
                        WHERE room_id=? AND is_primary=TRUE ORDER BY photo_id LIMIT 1
                        """, relative, showInGallery, roomId);
                if (replaced == 0) {
                    jdbc.update("INSERT INTO room_photos (room_id,image_url,is_primary,show_in_gallery) VALUES (?,?,TRUE,?)",
                            roomId, relative, Boolean.TRUE.equals(showInGallery));
                }
            } else {
                jdbc.update("INSERT INTO room_photos (room_id,image_url,is_primary,sort_order) VALUES (?,?,FALSE,0)", roomId, relative);
            }
            activityLog.record("room_photo_uploaded", "Room photo uploaded", "room", roomId,
                    "Uploaded %s photo for room #%d.".formatted(primary ? "a primary" : "an additional", roomId));
            return Map.of("imageUrl",relative);
        } catch(Exception ex) { try { Files.deleteIfExists(target); } catch(Exception ignored) {} throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,"Room image upload failed"); }
    }

    @DeleteMapping("/rooms/{roomId}/photos/{photoId}")
    @Transactional
    public Map<String,Object> deleteRoomPhoto(@PathVariable long roomId,@PathVariable long photoId) {
        Map<String,Object> photo;
        try {
            photo=jdbc.queryForMap("SELECT image_url AS imageUrl FROM room_photos WHERE room_id=? AND photo_id=?",roomId,photoId);
        } catch(org.springframework.dao.EmptyResultDataAccessException e) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Room image not found");
        }
        String storedPath=(String)photo.get("imageUrl");
        jdbc.update("DELETE FROM room_photos WHERE room_id=? AND photo_id=?",roomId,photoId);
        activityLog.record("room_photo_removed", "Room photo removed", "room", roomId,
                "Removed photo #%d from room #%d.".formatted(photoId, roomId));
        Path file = safeUploadPath(storedPath, "room-images", roomId);
        if (file != null) {
            try {
                Files.deleteIfExists(file);
            } catch (java.io.IOException ex) {
                throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "Room photo could not be removed.");
            }
        }
        return Map.of("deleted",true);
    }

    @GetMapping("/leases")
    public Object leases(@RequestParam(name = "leaseId", required = false) Long leaseId) {
        // Keep the lease detail read on the same collection route used by the
        // lease table. Both paths remain protected by the admin-only matcher.
        if (leaseId != null) return leaseDetails(leaseId);
        return jdbc.queryForList(requireNonNull("""
                SELECT l.lease_id AS id, DATE_FORMAT(l.start_date,'%%Y-%%m-%%d') AS startDate,
                       DATE_FORMAT(l.end_date,'%%Y-%%m-%%d') AS endDate,
                       l.monthly_rent AS monthlyRent, l.lease_status AS status,
                       (%s) AS applicationUnread,
                       l.deposit_amount AS securityDeposit,l.advance_last_month_rent AS advanceLastMonthRent,
                       l.monthly_due_day AS monthlyDueDay,l.terms,
                       CONCAT(DATE_FORMAT(l.start_date,'%%Y%%m'),'-',LPAD(l.lease_id,5,'0')) AS leaseNumber,
                       GREATEST(1,TIMESTAMPDIFF(MONTH,l.start_date,CURRENT_DATE)+1) AS tenancyMonth,
                       tp.tenant_id AS tenantId,tp.full_name AS tenantName,tp.is_deleted AS tenantDeleted,
                       COALESCE(tp.contact_email,u.email) AS tenantEmail,tp.phone AS tenantPhone,tp.address AS tenantAddress,
                       r.room_id AS roomId,r.room_code AS roomCode,
                       COALESCE(NULLIF(TRIM(r.name),''),CONCAT_WS(' - ',NULLIF(TRIM(r.building),''),COALESCE(NULLIF(TRIM(r.category),''),NULLIF(TRIM(r.floor),'')),CONCAT('Room ',r.room_code,CASE WHEN NULLIF(TRIM(r.room_number),'') IS NULL THEN '' ELSE CONCAT('-',TRIM(r.room_number)) END))) AS roomName
                FROM leases l JOIN tenant_profiles tp ON tp.tenant_id=l.tenant_id
                JOIN users u ON u.user_id=tp.user_id
                JOIN rooms r ON r.room_id=l.room_id
                WHERE l.is_deleted=FALSE AND NOT EXISTS (
                    SELECT 1 FROM audit_logs hidden
                    WHERE hidden.action='lease_hidden' AND hidden.entity_type='lease' AND hidden.entity_id=l.lease_id
                      AND hidden.audit_log_id>COALESCE((
                          SELECT MAX(restored.audit_log_id) FROM audit_logs restored
                          WHERE restored.action='admin_lease_restored' AND restored.entity_type='lease'
                            AND restored.entity_id=l.lease_id),0))
                ORDER BY (l.lease_status='active') DESC,applicationUnread DESC,l.start_date DESC
                """.formatted(UNREAD_APPLICATION_LEASE)));
    }

    @PutMapping("/leases/{leaseId}/viewed")
    public ResponseEntity<Void> markApplicationLeaseViewed(@PathVariable long leaseId) {
        jdbc.update("UPDATE leases SET application_unread=FALSE WHERE lease_id=? AND application_unread", leaseId);
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/payments")
    public List<Map<String,Object>> payments() {
        return paymentRows(null);
    }

    @GetMapping("/payments/{paymentId}")
    public Map<String,Object> paymentDetails(@PathVariable long paymentId) {
        return paymentRows(paymentId).stream().findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Payment was not found"));
    }

    private static final String DISPOSED_DEPOSIT = """
            (linked.status='refunded' OR (SELECT JSON_UNQUOTE(JSON_EXTRACT(a.details_json,'$.status'))
                FROM audit_logs a WHERE a.entity_type='payment' AND a.entity_id=linked.payment_id
                  AND a.action='security_deposit_status' ORDER BY a.audit_log_id DESC LIMIT 1)
                IN ('used','refunded'))
            """;
    private static final String PAYMENT_EDIT_LOCK = """
            EXISTS (SELECT 1 FROM payments linked
                    WHERE (linked.payment_id=p.payment_id OR linked.invoice_id=p.invoice_id) AND
            """ + DISPOSED_DEPOSIT + ")";

    private List<Map<String,Object>> paymentRows(Long paymentId) {
        String sql = """
                SELECT p.payment_id AS id,p.invoice_id AS invoiceId,
                       COALESCE(p.lease_id,i.lease_id) AS leaseId,
                """ + PAYMENT_EDIT_LOCK + """
                        AS editLocked,
                       (SELECT DATE_FORMAT(lt.recorded_at,'%Y-%m-%dT%H:%i:%s+08:00')
                        FROM ledger_transactions lt WHERE lt.payment_id=p.payment_id AND lt.transaction_type='adjustment'
                        ORDER BY lt.ledger_transaction_id DESC LIMIT 1) AS editedAt,
                       p.tenant_id AS tenantId,tp.full_name AS tenantName,
                       tp.is_deleted AS tenantDeleted,
                       l.is_deleted AS leaseDeleted,
                       CONCAT(DATE_FORMAT(l.start_date,'%Y%m'),'-',LPAD(l.lease_id,5,'0')) AS leaseNumber,
                       p.invoice_id AS billingId,i.invoice_number AS invoiceNumber,
                       i.billing_period_start AS periodStart,i.billing_period_end AS periodEnd,
                       p.payment_for AS paymentFor,p.description,
                       p.bill_items_snapshot AS billItemsSnapshot,
                       DATE_FORMAT(p.coverage_month,'%Y-%m') AS coverageMonth,
                       p.amount,p.payment_method AS method,p.external_reference AS reference,
                       p.status,p.paid_at AS paidAt,p.notes,
                       (SELECT lt.transaction_hash FROM ledger_transactions lt
                        WHERE lt.payment_id=p.payment_id
                          AND lt.transaction_type IN ('payment','adjustment')
                        ORDER BY lt.ledger_transaction_id DESC LIMIT 1) AS transactionHash,
                       (SELECT lt.transaction_hash FROM ledger_transactions lt
                        WHERE lt.payment_id=p.payment_id
                          AND lt.transaction_type IN ('payment','adjustment')
                        ORDER BY lt.ledger_transaction_id DESC LIMIT 1 OFFSET 1) AS previousTransactionHash,
                       CASE p.recorded_by WHEN 'admin' THEN 'Admin' ELSE 'Staff-recorded' END AS source,
                       i.amount_due AS invoiceTotal,
                       COALESCE(charges.depositTotal,NULLIF(
                """ + BILLED_LEGACY_DEPOSIT + """
                       ,0)) AS invoicedDeposit,
                       JSON_UNQUOTE(JSON_EXTRACT(deposit.details_json,'$.status')) AS depositStatus,
                       CASE WHEN deposit.audit_log_id IS NOT NULL THEN 1 ELSE 0 END AS depositLocksPayment,
                       CASE WHEN EXISTS (
                           SELECT 1 FROM audit_logs change_log
                           WHERE change_log.entity_type='invoice' AND change_log.entity_id=i.invoice_id
                             AND change_log.action='admin_billing_deposit_changed'
                             AND change_log.audit_log_id>deposit.audit_log_id
                       ) THEN 1 ELSE 0 END AS depositChangedAfterDisposition,
                       CAST(JSON_UNQUOTE(JSON_EXTRACT(deposit.details_json,'$.amount')) AS DECIMAL(12,2)) AS disposedDepositAmount,
                       CASE WHEN p.payment_method IN ('cash','security_deposit_credit') THEN 'Not required' ELSE 'No proof uploaded' END AS proofStatus,
                       COALESCE(
                           NULLIF(CONCAT_WS(' - ',
                               NULLIF(TRIM(r.building),''),
                               COALESCE(NULLIF(TRIM(r.category),''),NULLIF(TRIM(r.floor),'')),
                               CONCAT('Room ',r.room_code,CASE WHEN NULLIF(TRIM(r.room_number),'') IS NULL THEN '' ELSE CONCAT('-',TRIM(r.room_number)) END)
                           ),''),
                           NULLIF(TRIM(r.name),''),
                           r.room_code
                       ) AS roomName,
                       GREATEST(COALESCE(i.amount_due,0)-COALESCE((SELECT SUM(confirmed.amount)
                           FROM payments confirmed WHERE confirmed.invoice_id=i.invoice_id
                             AND confirmed.status='confirmed'),0),0) AS billingBalance
                FROM payments p
                LEFT JOIN invoices i ON i.invoice_id=p.invoice_id
                LEFT JOIN leases l ON l.lease_id=COALESCE(p.lease_id,i.lease_id)
                LEFT JOIN tenant_profiles tp ON tp.tenant_id=COALESCE(p.tenant_id,l.tenant_id)
                LEFT JOIN users u ON u.user_id=tp.user_id
                LEFT JOIN rooms r ON r.room_id=l.room_id
                LEFT JOIN (
                    SELECT invoice_id,
                           SUM(CASE WHEN charge_type='security_deposit' THEN amount END) AS depositTotal
                    FROM invoice_charges GROUP BY invoice_id
                ) charges ON charges.invoice_id=i.invoice_id
                LEFT JOIN audit_logs deposit ON deposit.audit_log_id=(
                    SELECT MAX(a.audit_log_id) FROM audit_logs a
                    WHERE a.entity_type='payment' AND a.entity_id=p.payment_id AND a.action='security_deposit_status'
                )
                """;
        List<Map<String,Object>> rows = paymentId != null
                ? jdbc.queryForList(sql + "WHERE p.payment_id=?", paymentId)
                : jdbc.queryForList(sql + "ORDER BY COALESCE(p.paid_at,p.created_at) DESC,p.payment_id DESC");
        for (Map<String,Object> row : rows) {
            BigDecimal depositAmount = paymentDepositAmount(row);
            BigDecimal depositBilled = (BigDecimal) row.remove("invoicedDeposit");
            if ("security_deposit_credit".equals(row.get("method"))) depositBilled = null;
            boolean depositChanged = ((Number) row.remove("depositChangedAfterDisposition")).intValue() != 0;
            row.remove("invoiceTotal");
            row.put("depositBilled", depositBilled);
            row.remove("disposedDepositAmount");
            row.put("depositAmount", depositAmount);
            if (depositAmount.signum() > 0 && row.get("depositStatus") == null) {
                row.put("depositStatus", "refunded".equals(row.get("status")) ? "refunded" : "unused");
            }
            Object recordedStatus = row.get("depositStatus");
            row.put("depositBillingStatus", depositChanged && depositBilled != null && "used".equals(recordedStatus)
                    ? "unused" : recordedStatus);
        }
        return rows;
    }

    private BigDecimal paymentDepositAmount(Map<String,Object> payment) {
        if (payment.get("disposedDepositAmount") instanceof BigDecimal amount) return amount;
        BigDecimal paid = (BigDecimal) payment.get("amount");
        if ("security_deposit_credit".equals(payment.get("method"))) return paid;
        if (String.valueOf(payment.get("paymentFor")).toLowerCase(Locale.ROOT).startsWith("security_deposit")) return paid;
        if (payment.get("billItemsSnapshot") instanceof String snapshot && !snapshot.isBlank()) {
            try {
                List<Map<String,Object>> items = JSON.readValue(snapshot, new TypeReference<>() {});
                if (items != null && !items.isEmpty()) {
                    BigDecimal allocated = BigDecimal.ZERO;
                    for (Map<String,Object> item : items) {
                        if (!"security_deposit".equals(item.get("type"))) continue;
                        Object amount = item.get("appliedAmount");
                        if (amount == null) amount = item.get("amount");
                        if (amount != null) allocated = allocated.add(new BigDecimal(amount.toString()));
                    }
                    return allocated.min(paid);
                }
            } catch (JacksonException | NumberFormatException ex) {
                return BigDecimal.ZERO;
            }
        }
        BigDecimal deposit = nz((BigDecimal) payment.get("invoicedDeposit"));
        BigDecimal invoiceTotal = nz((BigDecimal) payment.get("invoiceTotal"));
        // Older mixed bill payments have no item allocation, so only use amounts that are unambiguous.
        if (invoiceTotal.signum() > 0 && (deposit.compareTo(invoiceTotal) == 0 || paid.compareTo(invoiceTotal) >= 0)) {
            return deposit.min(paid);
        }
        return BigDecimal.ZERO;
    }

    @PostMapping("/payments/{paymentId}/security-deposit-status")
    @Transactional
    public Map<String,Object> updateSecurityDepositStatus(@PathVariable long paymentId,
            @Valid @RequestBody DepositStatusUpdate request) {
        if (jdbc.queryForList("""
                SELECT p.payment_id,i.invoice_id FROM payments p LEFT JOIN invoices i ON i.invoice_id=p.invoice_id
                WHERE p.payment_id=? AND p.status IN ('confirmed','refunded') FOR UPDATE
                """, paymentId).isEmpty()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Security deposit payment was not found");
        }
        Map<String,Object> payment = paymentRows(paymentId).get(0);
        BigDecimal amount = (BigDecimal) payment.get("depositAmount");
        if (amount.signum() <= 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"This payment has no recorded security deposit amount");
        }
        String currentStatus = (String) payment.get("depositBillingStatus");
        if (request.currentStatus() != null && !request.currentStatus().equals(currentStatus)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,"The security deposit status changed. Confirm the current status.");
        }
        if (request.status().equals(currentStatus)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,"The security deposit already has this status");
        }
        BigDecimal billedAmount = (BigDecimal) payment.get("depositBilled");
        BigDecimal statusAmount = billedAmount == null ? amount : billedAmount;
        if (request.billedAmount() != null && statusAmount.compareTo(request.billedAmount()) != 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,"The billed security deposit changed. Confirm the updated amount.");
        }
        jdbc.update("""
                INSERT INTO audit_logs (user_id,action,entity_type,entity_id,details_json,ip_address)
                SELECT u.user_id,'security_deposit_status','payment',p.payment_id,
                       JSON_OBJECT('status',?,'previousStatus',?,'amount',CAST(? AS DECIMAL(12,2)),
                                   'statusAmount',CAST(? AS DECIMAL(12,2)),'account',u.username,'email',u.email,
                                   'role',r.name,'paymentNumber',%s),?
                FROM users u JOIN roles r ON r.role_id=u.role_id JOIN payments p ON p.payment_id=? WHERE u.user_id=?
                """.formatted(AdminActivityLog.PAYMENT_NUMBER), request.status(), currentStatus, amount, statusAmount,
                activityLog.ipAddress(), paymentId, activityLog.actorId());
        return Map.of("depositStatus",request.status());
    }

    private void ensureDepositUnused(long paymentId) {
        if (!jdbc.queryForList("""
                SELECT audit_log_id FROM audit_logs
                WHERE entity_type='payment' AND entity_id=? AND action='security_deposit_status'
                LIMIT 1 FOR UPDATE
                """, Long.class, paymentId).isEmpty()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,"This payment has a recorded security deposit status history");
        }
    }

    @GetMapping("/payments/outstanding-billings")
    public List<Map<String,Object>> outstandingPaymentBillings() {
        return jdbc.queryForList("""
                SELECT i.invoice_id AS id,i.invoice_number AS invoiceNumber,i.lease_id AS leaseId,
                       tp.tenant_id AS tenantId,tp.full_name AS tenantName,
                       CONCAT(DATE_FORMAT(l.start_date,'%Y%m'),'-',LPAD(l.lease_id,5,'0')) AS leaseNumber,
                       i.billing_period_start AS periodStart,i.due_date AS dueDate,
                       CASE WHEN i.due_date<CURRENT_DATE THEN 'Overdue'
                            WHEN COALESCE(paid.amountPaid,0)>0 THEN 'Partially paid'
                            ELSE 'Unpaid' END AS status,
                       i.amount_due-COALESCE(paid.amountPaid,0) AS balance
                """ + OUTSTANDING_BILLINGS + "ORDER BY CASE WHEN i.due_date<CURRENT_DATE OR COALESCE(paid.amountPaid,0)=0 THEN 0 ELSE 1 END, i.invoice_id DESC");
    }

    @GetMapping("/billings")
    public Object billings(@RequestParam(name="invoiceId",required=false) Long invoiceId,
            @RequestParam(name="deleted",defaultValue="false") boolean deleted) {
        if(invoiceId!=null){
            long leaseId;
            try { leaseId=Objects.requireNonNull(jdbc.queryForObject("SELECT lease_id FROM invoices WHERE invoice_id=?",Long.class,invoiceId), "Invoice has no lease"); }
            catch(org.springframework.dao.EmptyResultDataAccessException ex){throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Billing was not found");}
            return leaseBillingDetails(leaseId,invoiceId);
        }
        List<Map<String,Object>> billings=jdbc.queryForList("SELECT " + BILLED_LEGACY_DEPOSIT + " AS legacyDeposit," + """
                       i.invoice_id AS id,i.lease_id AS leaseId,i.invoice_number AS invoiceNumber,
                       i.invoice_type AS type,DATE_FORMAT(i.billing_period_start,'%Y-%m-%d') AS periodStart,
                       DATE_FORMAT(i.billing_period_end,'%Y-%m-%d') AS periodEnd,
                       COALESCE(i.issued_date,DATE(i.created_at)) AS issuedDate,i.due_date AS dueDate,i.notes,
                       CONCAT(DATE_FORMAT(l.start_date,'%Y%m'),'-',LPAD(l.lease_id,5,'0')) AS leaseNumber,
                       l.monthly_rent AS monthlyRent,l.monthly_rent AS leaseMonthlyRent,
                       l.deposit_amount AS leaseSecurityDeposit,l.start_date AS leaseStartDate,l.end_date AS leaseEndDate,
                       i.amount_due AS total,
                       COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=i.invoice_id AND p.status='confirmed'),0) AS amountPaid,
                       GREATEST(i.amount_due-COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=i.invoice_id AND p.status='confirmed'),0),0) AS balance,
                       CASE WHEN i.status <> 'paid' AND i.due_date < CURRENT_DATE THEN 'overdue' ELSE i.status END AS status,
                       i.is_deleted AS isDeleted,
                       tp.tenant_id AS tenantId,tp.full_name AS tenantName,tp.is_deleted AS tenantDeleted,r.room_code AS roomCode,
                       COALESCE(NULLIF(TRIM(r.name),''),CONCAT_WS(' - ',NULLIF(TRIM(r.building),''),COALESCE(NULLIF(TRIM(r.category),''),NULLIF(TRIM(r.floor),'')),CONCAT('Room ',r.room_code,CASE WHEN NULLIF(TRIM(r.room_number),'') IS NULL THEN '' ELSE CONCAT('-',TRIM(r.room_number)) END))) AS roomName
                FROM invoices i JOIN leases l ON l.lease_id=i.lease_id
                JOIN tenant_profiles tp ON tp.tenant_id=l.tenant_id
                JOIN rooms r ON r.room_id=l.room_id
                WHERE i.is_deleted=? AND (? OR i.status<>'void')
                ORDER BY i.invoice_id DESC
                """,deleted,deleted);
        for(Map<String,Object> billing:billings){
            long invoiceKey=((Number)billing.get("id")).longValue();
            List<Map<String,Object>> charges=jdbc.queryForList("SELECT charge_id AS id,description,charge_type AS type,amount FROM invoice_charges WHERE invoice_id=? ORDER BY charge_id",invoiceKey);
            addChargePaymentInfo(invoiceKey,charges);
            populateBilledAmounts(billing, charges);
            billing.put("payments",billingPayments(invoiceKey));
        }
        return billings;
    }

    private void populateBilledAmounts(Map<String,Object> billing, List<Map<String,Object>> charges) {
        BigDecimal legacyDeposit = nz((BigDecimal) billing.remove("legacyDeposit"));
        if (legacyDeposit.signum() > 0) {
            charges.add(Map.of("description", "Security Deposit", "type", "security_deposit", "amount", legacyDeposit));
        }
        BigDecimal total = (BigDecimal) billing.get("total");
        BigDecimal rent = "rent".equals(billing.get("type")) ? total.subtract(sumChargeRows(charges)).max(BigDecimal.ZERO) : BigDecimal.ZERO;
        billing.put("rentDue", rent);
        billing.put("monthlyRent", rent);
        billing.put("otherDue", total.subtract(rent).max(BigDecimal.ZERO));
        billing.put("charges", charges);
    }

    private List<Map<String,Object>> billingPayments(long invoiceId) {
        return jdbc.queryForList("""
                SELECT p.payment_id AS id,p.amount,p.payment_for AS paymentFor,p.description,
                """ + PAYMENT_EDIT_LOCK + """
                        AS editLocked,
                       p.bill_items_snapshot AS billItemsSnapshot,
                       DATE_FORMAT(p.coverage_month,'%Y-%m') AS coverageMonth,p.notes,
                       p.payment_method AS method,p.external_reference AS reference,
                       p.status,p.paid_at AS paidAt,
                       CASE p.recorded_by WHEN 'admin' THEN 'Admin' ELSE 'Staff-recorded' END AS source
                FROM payments p
                WHERE p.invoice_id=? AND p.status<>'superseded'
                ORDER BY COALESCE(p.paid_at,p.created_at) DESC,p.payment_id DESC
                """,invoiceId);
    }

    public record PromissoryNoteCreate(@NotNull UUID requestId,
            @NotNull @DecimalMin("0.01") @jakarta.validation.constraints.Digits(integer=10,fraction=2) BigDecimal amount,
            @NotNull LocalDate promisedDate, @NotBlank @Size(max=500) String reason, @Size(max=2000) String note) {}

    @GetMapping("/billings/{invoiceId}/promissory-notes")
    public List<Map<String,Object>> promissoryNotes(@PathVariable long invoiceId) {
        return jdbc.queryForList("""
                SELECT a.audit_log_id AS id,a.created_at AS recordedAt,u.username AS recordedBy,
                       a.details_json->>'$.unpaid' AS unpaid,a.details_json->>'$.amount' AS amount,
                       a.details_json->>'$.promisedDate' AS promisedDate,a.details_json->>'$.reason' AS reason,
                       a.details_json->>'$.note' AS note
                FROM audit_logs a LEFT JOIN users u ON u.user_id=a.user_id
                WHERE a.entity_type='invoice' AND a.entity_id=? AND a.action='billing_promissory_note' AND JSON_EXTRACT(a.details_json,'$.deletedBy') IS NULL
                ORDER BY a.audit_log_id DESC
                """, invoiceId);
    }

    @DeleteMapping("/billings/{invoiceId}/promissory-notes/{noteId}")
    @Transactional
    public List<Map<String,Object>> deletePromissoryNote(@PathVariable long invoiceId, @PathVariable long noteId) {
        int removed = jdbc.update("""
                UPDATE audit_logs SET details_json=JSON_SET(details_json,'$.deletedBy',?,'$.deletedAt',CURRENT_TIMESTAMP)
                WHERE audit_log_id=? AND entity_id=? AND entity_type='invoice' AND action='billing_promissory_note'
                AND JSON_EXTRACT(details_json,'$.deletedBy') IS NULL
                """, activityLog.actorId(), noteId, invoiceId);
        if (removed > 0) activityLog.record("promise_deleted", "Promissory note deleted", "invoice", invoiceId,
                "Deleted note #" + noteId + " from invoice #" + invoiceId + ".");
        return promissoryNotes(invoiceId);
    }

    @PostMapping("/billings/{invoiceId}/promissory-notes")
    @Transactional
    public List<Map<String,Object>> recordPromissoryNote(@PathVariable long invoiceId,
            @Valid @RequestBody PromissoryNoteCreate request) {
        var totals = jdbc.queryForList("""
                SELECT i.amount_due FROM invoices i JOIN leases l ON l.lease_id=i.lease_id
                JOIN tenant_profiles tp ON tp.tenant_id=l.tenant_id
                WHERE i.invoice_id=? AND i.is_deleted=FALSE AND i.status<>'void' AND tp.is_deleted=FALSE FOR UPDATE
                """, BigDecimal.class, invoiceId);
        if (totals.isEmpty()) throw new ResponseStatusException(HttpStatus.CONFLICT, "This billing cannot accept notes.");
        if (!jdbc.queryForList("""
                SELECT audit_log_id FROM audit_logs WHERE entity_type='invoice' AND entity_id=?
                AND action='billing_promissory_note' AND details_json->>'$.requestId'=? FOR UPDATE
                """, Long.class, invoiceId, request.requestId().toString()).isEmpty()) return promissoryNotes(invoiceId);
        BigDecimal paid = jdbc.queryForObject(
                "SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=? AND status='confirmed'",
                BigDecimal.class, invoiceId);
        BigDecimal unpaid = totals.get(0).subtract(nz(paid));
        if (request.amount().compareTo(unpaid) > 0) throw new ResponseStatusException(HttpStatus.CONFLICT,
                "The promised amount exceeds the remaining balance of PHP " + unpaid.max(BigDecimal.ZERO) + ".");
        if (request.promisedDate().isBefore(LocalDate.now(ZoneId.of("Asia/Manila"))))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose today or a later promised payment date.");
        jdbc.update("""
                INSERT INTO audit_logs (user_id,action,entity_type,entity_id,details_json)
                VALUES (?,'billing_promissory_note','invoice',?,JSON_OBJECT('requestId',?,'unpaid',?,'amount',?,
                    'promisedDate',?,'reason',?,'note',?))
                """, activityLog.actorId(), invoiceId, request.requestId().toString(), unpaid, request.amount(),
                request.promisedDate().toString(), request.reason().strip(),
                request.note() != null && !request.note().isBlank() ? request.note().strip() :
                String.format(Locale.ENGLISH, "The tenant and the owner agreed that the tenant will pay the ₱%,.2f balance on or before %s.",
                        request.amount(), request.promisedDate().format(
                                java.time.format.DateTimeFormatter.ofPattern("MM/dd/uuuu", Locale.ENGLISH))));
        activityLog.record("promise_recorded", "Promissory note recorded", "invoice", invoiceId,
                "Recorded a promise to pay ₱%s by %s for invoice #%d.".formatted(
                        request.amount().toPlainString(), request.promisedDate(), invoiceId));
        return promissoryNotes(invoiceId);
    }

    @PostMapping("/billings")
    @Transactional
    public Map<String,Object> createBilling(@Valid @RequestBody BillingCreate request) {
        return saveBilling(request);
    }

    private Map<String,Object> saveBilling(BillingCreate request) {
        Map<String,Object> lease;
        try {
            lease = jdbc.queryForMap("SELECT tenant_id AS tenantId,monthly_rent AS monthlyRent,start_date AS startDate,end_date AS endDate,lease_status AS status FROM leases WHERE lease_id=? AND is_deleted=FALSE FOR UPDATE", request.leaseId());
        } catch (org.springframework.dao.EmptyResultDataAccessException ex) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Lease was not found");
        }
        if (!"active".equalsIgnoreCase(String.valueOf(lease.get("status"))))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"Only active leases can be billed");
        if (request.dueDate().isBefore(request.issuedDate()))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Due date must be on or after the issued date");
        List<BillingCharge> charges = request.charges()==null?List.of():request.charges();
        long requestedDeposits = charges.stream()
                .filter(charge -> "security_deposit".equalsIgnoreCase(charge.type().trim())).count();
        if (requestedDeposits > 1 || requestedDeposits > 0 && billedSecurityDepositForLease(request.leaseId()).signum() > 0)
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "This lease already has a security deposit charge. Only one is allowed.");
        if (charges.stream().anyMatch(charge -> "security_deposit".equalsIgnoreCase(charge.type().trim())
                && charge.amount().compareTo((BigDecimal) lease.get("monthlyRent")) > 0))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "Security deposit charge cannot exceed one month of rent.");
        BigDecimal rent = request.includeRent()?((BigDecimal)lease.get("monthlyRent")):BigDecimal.ZERO;
        BigDecimal other = sumBillingCharges(charges);
        BigDecimal total = rent.add(other);
        if (total.compareTo(BigDecimal.ZERO)<=0)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Add rent or at least one charge to create a billing");
        String requestedStatus=blank(request.status())?"unpaid":request.status().trim().toLowerCase();
        BigDecimal paymentAmount=request.paymentAmount()==null?BigDecimal.ZERO:request.paymentAmount();
        if(!List.of("unpaid","partially_paid","paid").contains(requestedStatus))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Choose a valid billing status");
        if("paid".equals(requestedStatus)&&paymentAmount.compareTo(total)!=0)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"A paid billing must include payment for the full amount");
        if("partially_paid".equals(requestedStatus)&&(paymentAmount.compareTo(BigDecimal.ZERO)<=0||paymentAmount.compareTo(total)>=0))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"A partially paid billing needs a payment below the total due");
        if("unpaid".equals(requestedStatus)&&paymentAmount.compareTo(BigDecimal.ZERO)>0)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Choose partially paid or paid when recording a payment");
        if (paymentAmount.signum() > 0) {
            requirePaymentReference(request.paymentMethod(), request.paymentReference());
            if ("other".equalsIgnoreCase(request.paymentMethod()) && blank(request.paymentDescription()))
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter a description for the Other payment method.");
        }
        String type = request.includeRent()?"rent":(charges.stream().anyMatch(c->"security_deposit".equals(c.type()))?"deposit":"fee");
        LocalDate leaseStart = ((java.sql.Date)lease.get("startDate")).toLocalDate();
        java.sql.Date leaseEnd = (java.sql.Date)lease.get("endDate");
        YearMonth month = request.coverageMonth() == null
                ? nextLeaseBillingMonth(request.leaseId(), leaseStart)
                : YearMonth.from(request.coverageMonth());
        if (month.isBefore(YearMonth.from(leaseStart)))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Billing month cannot be before the lease starts");
        BillingCoverage coverage = monthlyBillingCoverage(leaseStart,
                leaseEnd == null ? null : leaseEnd.toLocalDate(), month);
        if (leaseEnd != null && coverage.start().isAfter(leaseEnd.toLocalDate()))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Billing month is after the lease ends");
        String invoiceNumber="BILL-"+month.toString().replace("-","")+"-"+randomHex(3).toUpperCase();
        KeyHolder key = new GeneratedKeyHolder();
        jdbc.update(connection->{
            var ps=connection.prepareStatement("INSERT INTO invoices (lease_id,invoice_number,invoice_type,billing_period_start,billing_period_end,issued_date,notes,amount_due,due_date,status) VALUES (?,?,?,?,?,?,?, ?,?,'unpaid')",Statement.RETURN_GENERATED_KEYS);
            ps.setLong(1,request.leaseId());ps.setString(2,invoiceNumber);ps.setString(3,type);
            ps.setDate(4,java.sql.Date.valueOf(coverage.start()));
            ps.setDate(5,java.sql.Date.valueOf(coverage.end()));
            ps.setDate(6,java.sql.Date.valueOf(request.issuedDate()));ps.setString(7,request.notes());
            ps.setBigDecimal(8,total);ps.setDate(9,java.sql.Date.valueOf(request.dueDate()));return ps;
        },key);
        long invoiceId=generatedId(key);
        List<Long> newChargeIds = new java.util.ArrayList<>();
        for(BillingCharge charge:charges){
            String chargeType=charge.type()==null?"other":charge.type().trim().toLowerCase(Locale.ROOT);
            if(!List.of("wifi","water","electric","security_deposit","other").contains(chargeType))
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Unsupported charge type");
            String description=billingChargeDescription(chargeType,charge.description());
            newChargeIds.add(insertBillingCharge(invoiceId, description, chargeType, charge.amount()));
        }
        logBillingCreated(invoiceId, invoiceNumber, request.leaseId(), total);
        if(request.paymentAmount()!=null&&request.paymentAmount().compareTo(BigDecimal.ZERO)>0){
            LocalDate paidDate=request.paidDate()==null?request.issuedDate():request.paidDate();
            String method=blank(request.paymentMethod())?"cash":request.paymentMethod().trim().toLowerCase();
            recordLeasePayment(request.leaseId(),new PaymentRecord(invoiceId,request.paymentAmount(),method,request.paymentReference(),paidDate,
                    "billing","other".equals(method) ? request.paymentDescription().trim() : null,month.atDay(1),null),newChargeIds);
        }
        return Map.of("invoiceId",invoiceId,"invoiceNumber",invoiceNumber,"total",total);
    }

    private static LocalDate invoiceMonthStart(String invoiceNumber, LocalDate fallback) {
        if (invoiceNumber != null && invoiceNumber.matches("BILL-[0-9]{6}-.*")) {
            try {
                return YearMonth.of(Integer.parseInt(invoiceNumber.substring(5,9)),
                                    Integer.parseInt(invoiceNumber.substring(9,11))).atDay(1);
            } catch (java.time.DateTimeException ignored) {
                // Legacy invoice numbers may not contain a valid billing month.
            }
        }
        return fallback;
    }

    private YearMonth nextLeaseBillingMonth(long leaseId, LocalDate leaseStart) {
        List<String> latest = jdbc.queryForList("""
                SELECT SUBSTRING(invoice_number,6,6) FROM invoices
                WHERE lease_id=? AND is_deleted=FALSE AND status<>'void'
                  AND invoice_number REGEXP '^BILL-[0-9]{6}-'
                ORDER BY SUBSTRING(invoice_number,6,6) DESC LIMIT 1
                """, String.class, leaseId);
        if (latest.isEmpty()) return YearMonth.from(leaseStart);
        return YearMonth.of(Integer.parseInt(latest.get(0).substring(0,4)),
                            Integer.parseInt(latest.get(0).substring(4,6))).plusMonths(1);
    }

    private record BillingCoverage(LocalDate start, LocalDate end) {}

    private static BillingCoverage monthlyBillingCoverage(LocalDate leaseStart, LocalDate leaseEnd,
            YearMonth billingMonth) {
        YearMonth firstMonth = YearMonth.from(leaseStart);
        long monthIndex = Math.max(0, (billingMonth.getYear() - firstMonth.getYear()) * 12L
                + billingMonth.getMonthValue() - firstMonth.getMonthValue());
        LocalDate start = leaseStart.plusMonths(monthIndex);
        LocalDate end = leaseStart.plusMonths(monthIndex + 1).minusDays(1);
        if (leaseEnd != null && !leaseEnd.isBefore(start) && leaseEnd.isBefore(end)) end = leaseEnd;
        return new BillingCoverage(start, end);
    }

    @GetMapping("/leases/{leaseId}/billings/{invoiceId}")
    public Map<String,Object> leaseBillingDetails(@PathVariable long leaseId,@PathVariable long invoiceId) {
        Map<String,Object> billing;
        try { billing=jdbc.queryForMap("SELECT " + BILLED_LEGACY_DEPOSIT + " AS legacyDeposit," + """
                       i.invoice_id AS id,i.lease_id AS leaseId,i.invoice_number AS invoiceNumber,i.invoice_type AS type,
                       i.billing_period_start AS periodStart,i.billing_period_end AS periodEnd,
                       i.issued_date AS issuedDate,
                       i.due_date AS dueDate,i.amount_due AS total,i.notes,
                       CASE WHEN i.status NOT IN ('paid','void') AND i.due_date<CURRENT_DATE THEN 'overdue' ELSE i.status END AS status,
                       i.is_deleted AS isDeleted,i.created_at AS createdAt,
                       l.monthly_rent AS monthlyRent,l.monthly_rent AS leaseMonthlyRent,
                       l.deposit_amount AS leaseSecurityDeposit,l.start_date AS leaseStartDate,l.end_date AS leaseEndDate,
                       CONCAT(DATE_FORMAT(l.start_date,'%Y%m'),'-',LPAD(l.lease_id,5,'0')) AS leaseNumber,
                       tp.tenant_id AS tenantId,tp.full_name AS tenantName,tp.is_deleted AS tenantDeleted,r.room_code AS roomCode,
                       COALESCE(NULLIF(TRIM(r.name),''),CONCAT_WS(' - ',NULLIF(TRIM(r.building),''),
                           COALESCE(NULLIF(TRIM(r.category),''),NULLIF(TRIM(r.floor),'')),
                           CONCAT('Room ',r.room_code,CASE WHEN NULLIF(TRIM(r.room_number),'') IS NULL THEN '' ELSE CONCAT('-',TRIM(r.room_number)) END))) AS roomName,
                       COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=i.invoice_id AND p.status='confirmed'),0) AS amountPaid
                FROM invoices i JOIN leases l ON l.lease_id=i.lease_id JOIN tenant_profiles tp ON tp.tenant_id=l.tenant_id
                JOIN rooms r ON r.room_id=l.room_id WHERE i.invoice_id=? AND i.lease_id=?
                """,invoiceId,leaseId); }
        catch(org.springframework.dao.EmptyResultDataAccessException ex){throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Billing was not found for this lease");}
        billing.put("balance",((BigDecimal)billing.get("total")).subtract((BigDecimal)billing.get("amountPaid")).max(BigDecimal.ZERO));
        List<Map<String,Object>> charges=jdbc.queryForList("SELECT charge_id AS id,description,charge_type AS type,amount FROM invoice_charges WHERE invoice_id=? ORDER BY charge_id",invoiceId);
        addChargePaymentInfo(invoiceId,charges);
        populateBilledAmounts(billing, charges);
        billing.put("payments",billingPayments(invoiceId));
        return billing;
    }

    @PutMapping("/billings/{invoiceId}")
    @Transactional
    public Map<String,Object> updateBilling(@PathVariable long invoiceId,@Valid @RequestBody BillingUpdate request) {
        if(request.dueDate().isBefore(request.issuedDate()))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Due date must be on or after the issued date");
        Map<String,Object> current;
        try { current=jdbc.queryForMap(requireNonNull("""
                SELECT i.lease_id AS leaseId,i.invoice_number AS invoiceNumber,i.invoice_type AS type,i.billing_period_start AS periodStart,
                       l.start_date AS leaseStart,l.end_date AS leaseEnd,
                       COALESCE(i.issued_date,DATE(i.created_at)) AS issuedDate,i.due_date AS dueDate,i.notes,i.status,
                       i.amount_due AS total,l.monthly_rent AS monthlyRent,%s AS billedCharges,%s AS legacyDeposit,
                       COALESCE(%s,0) AS itemizedDeposit,
                       COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=i.invoice_id AND p.status='confirmed'),0) AS paid
                FROM invoices i JOIN leases l ON l.lease_id=i.lease_id
                WHERE i.invoice_id=? AND i.status<>'void' AND i.is_deleted=FALSE FOR UPDATE
                """.formatted(BILLED_CHARGES, BILLED_LEGACY_DEPOSIT, ITEMIZED_DEPOSIT)),invoiceId); }
        catch(org.springframework.dao.EmptyResultDataAccessException ex){throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Billing was not found");}
        Object rawPeriodStart = current.get("periodStart");
        LocalDate periodStart = rawPeriodStart instanceof java.sql.Date sqlDate
                ? sqlDate.toLocalDate()
                : rawPeriodStart instanceof LocalDate localDate
                        ? localDate
                        : null;
        LocalDate billingMonth = invoiceMonthStart((String)current.get("invoiceNumber"), periodStart);
        LocalDate originalBillingMonth = billingMonth;
        YearMonth requestedCoverageMonth = request.coverageMonth() == null
                ? YearMonth.from(billingMonth) : YearMonth.from(request.coverageMonth());
        if (requestedCoverageMonth.isBefore(YearMonth.from(billingMonth)))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "Choose the current billing month or a later month");
        LocalDate leaseStart = ((java.sql.Date)current.get("leaseStart")).toLocalDate();
        java.sql.Date leaseEndDate = (java.sql.Date)current.get("leaseEnd");
        if (requestedCoverageMonth.isBefore(YearMonth.from(leaseStart)))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Coverage month cannot be before the lease starts");
        BillingCoverage updatedCoverage = monthlyBillingCoverage(leaseStart,
                leaseEndDate == null ? null : leaseEndDate.toLocalDate(), requestedCoverageMonth);
        if (leaseEndDate != null && updatedCoverage.start().isAfter(leaseEndDate.toLocalDate()))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Coverage month is after the lease ends");
        boolean coverageChanged = !requestedCoverageMonth.equals(YearMonth.from(billingMonth));
        String originalInvoiceNumber = (String)current.get("invoiceNumber");
        String updatedInvoiceNumber = coverageChanged && originalInvoiceNumber.matches("BILL-[0-9]{6}-.*")
                ? "BILL-" + requestedCoverageMonth.toString().replace("-", "") + originalInvoiceNumber.substring(11)
                : originalInvoiceNumber;
        billingMonth = requestedCoverageMonth.atDay(1);
        boolean previouslyIncludedRent = "rent".equals(current.get("type"));
        boolean includesRent = request.includeRent() == null ? previouslyIncludedRent : request.includeRent();
        BigDecimal legacyDeposit = (BigDecimal) current.get("legacyDeposit");
        BigDecimal billedExtras = ((BigDecimal) current.get("billedCharges")).add(legacyDeposit);
        BigDecimal previousTotal = (BigDecimal) current.get("total");
        BigDecimal rent = includesRent
                ? (previouslyIncludedRent ? previousTotal.subtract(billedExtras).max(BigDecimal.ZERO) : (BigDecimal) current.get("monthlyRent"))
                : BigDecimal.ZERO;
        List<BillingCharge> charges=request.charges();
        BigDecimal other = charges == null ? billedExtras : sumBillingCharges(charges);
        BigDecimal total=rent.add(other), paid=(BigDecimal)current.get("paid");
        if (previouslyIncludedRent && !includesRent && paid.signum() > 0)
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "Keep lease rent on a billing with confirmed payments. The unpaid charges remain in its balance.");
        if (total.signum() <= 0)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "Add at least one charge or include lease rent before saving this billing");
        String requestedStatus=blank(request.status())?null:request.status().trim().toLowerCase(Locale.ROOT);
        String directMethod=blank(request.directPaymentMethod())?"none":request.directPaymentMethod().trim().toLowerCase(Locale.ROOT);
        BigDecimal paymentAmount=nz(request.paymentAmount());
        boolean hasNewPayment=paymentAmount.signum()>0;
        if (hasNewPayment) {
            requirePaymentReference(request.paymentMethod(), request.paymentReference());
            if ("other".equalsIgnoreCase(request.paymentMethod()) && blank(request.paymentDescription()))
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter a description for the Other payment method.");
        }
        BigDecimal projectedPaid=paid.add(paymentAmount);
        if(requestedStatus!=null&&!List.of("unpaid","partially_paid","paid","void").contains(requestedStatus))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Unsupported billing status");
        if(!"none".equals(directMethod)&&!List.of("cash","direct_to_owner").contains(directMethod))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Unsupported direct payment method");
        BigDecimal previousDeposit = ((BigDecimal) current.get("itemizedDeposit")).add(legacyDeposit);
        BigDecimal updatedDeposit = charges == null ? previousDeposit : charges.stream()
                .filter(charge -> "security_deposit".equalsIgnoreCase(charge.type().trim()))
                .map(charge -> charge.amount().setScale(2, RoundingMode.HALF_UP))
                .reduce(BigDecimal.ZERO, (subtotal, addend) -> subtotal.add(addend));
        if (charges != null) {
            BigDecimal projectedBilled = billedSecurityDepositForLease(((Number) current.get("leaseId")).longValue())
                    .subtract((BigDecimal) current.get("itemizedDeposit")).add(updatedDeposit);
            requireBilledDepositNotBelowCredit(((Number) current.get("leaseId")).longValue(), projectedBilled);
        }
        if (updatedDeposit.compareTo(previousDeposit) < 0) {
            requireUnusedBillingDeposit(invoiceId);
        }
        boolean changed=total.compareTo(previousTotal)!=0;
        boolean removedChargePayments=false;
        List<String> chargeChanges = new java.util.ArrayList<>();
        if(charges!=null){
            List<Long> retainedIds=charges.stream().map(charge -> charge.id()).filter(Objects::nonNull).toList();
            Map<Long, Map<String, Object>> currentCharges = new LinkedHashMap<>();
            List<Map<String,Object>> currentChargeRows = jdbc.queryForList("SELECT charge_id AS id,charge_type AS type,description,amount FROM invoice_charges WHERE invoice_id=? ORDER BY charge_id",invoiceId);
            addChargePaymentInfo(invoiceId, currentChargeRows);
            for (Map<String,Object> charge : currentChargeRows) {
                currentCharges.put(((Number) charge.get("id")).longValue(), charge);
            }
            List<BillingCharge> submittedDeposits = charges.stream()
                    .filter(charge -> "security_deposit".equalsIgnoreCase(charge.type().trim())).toList();
            long existingDeposits = currentChargeRows.stream()
                    .filter(charge -> "security_deposit".equals(charge.get("type"))).count();
            boolean addedDeposit = submittedDeposits.stream()
                    .anyMatch(charge -> charge.id() == null || !currentCharges.containsKey(charge.id())
                            || !"security_deposit".equals(currentCharges.get(charge.id()).get("type")));
            if (submittedDeposits.stream().anyMatch(charge ->
                    charge.amount().compareTo((BigDecimal) current.get("monthlyRent")) > 0
                    && (charge.id() == null || !currentCharges.containsKey(charge.id())
                        || !"security_deposit".equals(currentCharges.get(charge.id()).get("type"))
                        || charge.amount().compareTo((BigDecimal) currentCharges.get(charge.id()).get("amount")) != 0)))
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                        "Security deposit charge cannot exceed one month of rent.");
            if (submittedDeposits.size() > 1 && (addedDeposit || existingDeposits <= 1))
                throw new ResponseStatusException(HttpStatus.CONFLICT,
                        "Only one security deposit charge is allowed per lease.");
            if (addedDeposit && billedSecurityDepositForLease(((Number) current.get("leaseId")).longValue())
                    .subtract((BigDecimal) current.get("itemizedDeposit")).signum() > 0)
                throw new ResponseStatusException(HttpStatus.CONFLICT,
                        "This lease already has a security deposit charge.");
            for (Map<String,Object> oldCharge : currentChargeRows) {
                if (!"security_deposit".equals(oldCharge.get("type")) || !Boolean.TRUE.equals(oldCharge.get("lockedForPayment"))) continue;
                long chargeId = ((Number) oldCharge.get("id")).longValue();
                BillingCharge submitted = charges.stream().filter(charge -> Objects.equals(charge.id(), chargeId))
                        .findFirst().orElse(null);
                if (submitted == null || !"security_deposit".equalsIgnoreCase(submitted.type())
                        || submitted.amount().compareTo((BigDecimal) oldCharge.get("amount")) != 0
                        || !Objects.equals(billingChargeDescription("security_deposit", submitted.description()), oldCharge.get("description")))
                    throw new ResponseStatusException(HttpStatus.CONFLICT,
                            "A security deposit charge linked to a payment cannot be changed or removed.");
            }
            for(Long keptId:retainedIds)if(!currentCharges.containsKey(keptId))throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"A charge does not belong to this billing");
            List<Long> removedIds = currentCharges.keySet().stream().filter(id -> !retainedIds.contains(id)).toList();
            if (!removedIds.isEmpty()) {
                List<Long> removedDepositIds = removedIds.stream()
                        .filter(id -> "security_deposit".equals(currentCharges.get(id).get("type"))).toList();
                if (!removedDepositIds.isEmpty() && updatedDeposit.compareTo(previousDeposit) >= 0)
                    requireUnusedBillingDeposit(invoiceId);
                removedChargePayments = voidPaymentsForRemovedCharges(invoiceId, removedIds, removedDepositIds);
                for (Long removedId : removedIds) {
                    jdbc.update("DELETE FROM invoice_charges WHERE charge_id=? AND invoice_id=?", removedId, invoiceId);
                    chargeChanges.add("Removed “" + currentCharges.get(removedId).get("description") + "” (charge #" + removedId + ").");
                }
                paid = nz(jdbc.queryForObject("SELECT SUM(amount) FROM payments WHERE invoice_id=? AND status='confirmed'", BigDecimal.class, invoiceId));
                projectedPaid = paid.add(paymentAmount);
            }
            for (BillingCharge charge : charges) {
                String chargeType = charge.type().trim().toLowerCase(Locale.ROOT);
                String description = billingChargeDescription(chargeType, charge.description());
                if (charge.id() == null) {
                    chargeChanges.add("Added “%s” for ₱%s.".formatted(description, charge.amount().toPlainString()));
                } else if (!changedFields(currentCharges.get(charge.id()), "type", chargeType, "description", description, "amount", charge.amount()).isEmpty()) {
                    chargeChanges.add("Updated charge #%d to “%s” for ₱%s.".formatted(charge.id(), description, charge.amount().toPlainString()));
                }
            }
        }
        if(total.compareTo(paid)<0 && total.compareTo(previousTotal)<0)
            throw new ResponseStatusException(HttpStatus.CONFLICT,"The corrected total cannot be below money already received");
        if("void".equals(requestedStatus)&&(hasNewPayment||paid.compareTo(total)<0))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"Only a fully paid billing can be voided");
        if(hasNewPayment&&paymentAmount.compareTo(total.subtract(paid))>0)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Payment exceeds the remaining billing balance");
        if(hasNewPayment&&blank(request.paymentMethod()))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Choose a payment method");
        if(hasNewPayment&&request.paymentDate()==null)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Choose the payment date");
        if(hasNewPayment&&!("none".equals(directMethod)))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Use either the payment received fields or direct payment, not both");
        if(!"none".equals(directMethod)&&!"paid".equals(requestedStatus))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Choose Paid before recording a direct payment");
        if(!"none".equals(directMethod)&&request.directPaymentDate()==null)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Choose the direct payment date");
        if("paid".equals(requestedStatus)&&paid.compareTo(total)<0&&!hasNewPayment&&"none".equals(directMethod)&&!removedChargePayments)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Record a payment before marking this billing paid");
        if(changed&&((BigDecimal)current.get("paid")).signum()>0){
            String correctionReason=blank(request.correctionReason())?"Billing charges updated by administrator.":request.correctionReason().trim();
            jdbc.update("INSERT INTO invoice_corrections (invoice_id,previous_total,corrected_total,reason) VALUES (?,?,?,?)",invoiceId,current.get("total"),total,correctionReason);
        }
        if(charges!=null){
            for(BillingCharge charge:charges){
                if(charge.amount().signum()<0)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Charge amounts cannot be negative");
                String chargeType=charge.type().trim().toLowerCase(Locale.ROOT);
                if(!List.of("wifi","water","electric","security_deposit","other").contains(chargeType))throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Unsupported charge type");
                billingChargeDescription(chargeType,charge.description());
            }
            for(BillingCharge charge:charges){
                String chargeType=charge.type().trim().toLowerCase(Locale.ROOT);
                String description=billingChargeDescription(chargeType,charge.description());
                if(charge.id()==null){
                    insertBillingCharge(invoiceId,description,chargeType,charge.amount());
                }else{
                    jdbc.update("UPDATE invoice_charges SET description=?,charge_type=?,amount=? WHERE charge_id=? AND invoice_id=?",description,chargeType,charge.amount(),charge.id(),invoiceId);
                }
            }
            if (legacyDeposit.signum() > 0) saveLegacyDeposit(invoiceId, BigDecimal.ZERO);
        }
        String type=includesRent?"rent":(charges==null?String.valueOf(current.get("type")):(charges.stream().anyMatch(c->"security_deposit".equalsIgnoreCase(c.type()))?"deposit":"fee"));
        String nextStatus="void".equals(requestedStatus)?"void":paid.compareTo(total)>=0?"paid":paid.signum()>0?"partially_paid":"unpaid";
        if("partially_paid".equals(requestedStatus)&&(projectedPaid.signum()==0||projectedPaid.compareTo(total)>=0))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Partial status requires an approved payment below the total due");
        if("unpaid".equals(requestedStatus)&&projectedPaid.signum()>0)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Billing status must reflect recorded payments");
        if (coverageChanged) {
            List<Long> linkedPaymentIds = jdbc.queryForList("""
                    SELECT payment_id FROM payments
                    WHERE invoice_id=? AND status IN ('pending','confirmed','void') FOR UPDATE
                    """, Long.class, invoiceId);
            for (Long paymentId : linkedPaymentIds)
                freezeLedgerDetails("lt.payment_id", paymentId, null);
            jdbc.update("""
                    UPDATE invoices SET issued_date=?,due_date=?,notes=?,invoice_type=?,amount_due=?,status=?,
                                        billing_period_start=?,billing_period_end=?,invoice_number=? WHERE invoice_id=?
                    """, request.issuedDate(),request.dueDate(),request.notes(),type,total,nextStatus,
                    updatedCoverage.start(),updatedCoverage.end(),updatedInvoiceNumber,invoiceId);
            for (Long paymentId : linkedPaymentIds) {
                jdbc.update("UPDATE payments SET coverage_month=? WHERE payment_id=? AND coverage_month IS NOT NULL",
                        requestedCoverageMonth.atDay(1), paymentId);
                appendPaymentLedgerEvent(paymentId,
                        "BILLING_MONTH_CHANGED|" + invoiceId + "|" + originalInvoiceNumber + "|"
                                + updatedInvoiceNumber + "|" + originalBillingMonth + "|" + requestedCoverageMonth,
                        "adjustment", null);
            }
        } else {
            jdbc.update("UPDATE invoices SET issued_date=?,due_date=?,notes=?,invoice_type=?,amount_due=?,status=? WHERE invoice_id=?",
                    request.issuedDate(),request.dueDate(),request.notes(),type,total,nextStatus,invoiceId);
        }
        if (previousDeposit.compareTo(updatedDeposit) != 0) {
            logDepositReprice(invoiceId, previousDeposit, updatedDeposit);
        }
        if(!"none".equals(directMethod)&&paid.compareTo(total)<0){
            BigDecimal remaining=total.subtract(paid);
            recordLeasePayment(((Number)current.get("leaseId")).longValue(),
                    new PaymentRecord(invoiceId,remaining,directMethod,null,request.directPaymentDate(),"billing",
                            "Direct payment recorded while editing billing",billingMonth,null), null);
        }
        if(hasNewPayment){
            recordLeasePayment(((Number)current.get("leaseId")).longValue(),
                    new PaymentRecord(invoiceId,paymentAmount,request.paymentMethod(),request.paymentReference(),request.paymentDate(),
                            "billing","other".equalsIgnoreCase(request.paymentMethod()) ? request.paymentDescription().trim() : null,billingMonth,null), null);
        }
        String resultingStatus = !"none".equals(directMethod) ? "paid"
                : hasNewPayment ? (projectedPaid.compareTo(total) >= 0 ? "paid" : "partially_paid") : nextStatus;
        String fields = changedFields(current, "issuedDate", request.issuedDate(), "dueDate", request.dueDate(),
                "notes", request.notes(), "type", type, "total", total, "status", resultingStatus);
        if (coverageChanged) fields += " Coverage changed to " + updatedCoverage.start() + " through " + updatedCoverage.end() + ".";
        String totalChange = changed ? " Total changed from ₱%s to ₱%s.".formatted(previousTotal.toPlainString(), total.toPlainString()) : "";
        String statusChange = !Objects.equals(current.get("status"), resultingStatus)
                ? " Status set to " + resultingStatus.replace('_', ' ') + "." : "";
        activityLog.record("billing_updated", "Billing updated", "invoice", invoiceId,
                "Saved billing #%d.%s%s%s%s".formatted(invoiceId, fields, totalChange, statusChange,
                        chargeChanges.isEmpty() ? "" : " " + String.join(" ", chargeChanges)));
        return Map.of("message","Billing updated");
    }

    @PutMapping("/leases/{leaseId}/billings/{invoiceId}")
    @Transactional
    public Map<String,Object> updateLeaseBilling(@PathVariable long leaseId,@PathVariable long invoiceId,@Valid @RequestBody BillingUpdate request) {
        if (jdbc.queryForList("SELECT invoice_id FROM invoices WHERE invoice_id=? AND lease_id=? FOR UPDATE",
                Long.class, invoiceId, leaseId).isEmpty()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Billing was not found for this lease");
        }
        return updateBilling(invoiceId,request);
    }

    private static final String BILLING_DELETION_STATE = """
            SELECT i.invoice_id AS id, i.invoice_number AS number, i.amount_due AS total, i.status,
                   COALESCE((SELECT SUM(p.amount) FROM payments p
                             WHERE p.invoice_id=i.invoice_id AND p.status='confirmed'),0) AS paid
            FROM invoices i
            """;

    private void requireBillingNotPartiallyPaid(Map<String,Object> billing, boolean deletingLease) {
        BigDecimal paid = (BigDecimal) billing.get("paid");
        BigDecimal total = (BigDecimal) billing.get("total");
        if (!"void".equals(billing.get("status")) && paid.signum() > 0 && paid.compareTo(total) < 0) {
            String target = deletingLease ? "the lease" : "the billing";
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "Billing " + billing.get("number") + " is partially paid. Void its confirmed payments before deleting " + target + ".");
        }
    }

    @DeleteMapping("/billings/{invoiceId}")
    @Transactional
    public Map<String,Object> voidBilling(@PathVariable long invoiceId) {
        Map<String,Object> billing = jdbc.queryForList(BILLING_DELETION_STATE
                        + "WHERE i.invoice_id=? FOR UPDATE", invoiceId)
                .stream().findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Billing was not found"));
        requireBillingNotPartiallyPaid(billing, false);
        Map<String,Object> invoiceState = jdbc.queryForMap("SELECT lease_id AS leaseId,is_deleted AS isDeleted FROM invoices WHERE invoice_id=?", invoiceId);
        long leaseId = ((Number) invoiceState.get("leaseId")).longValue();
        BigDecimal depositOnBilling = nz(jdbc.queryForObject("""
                SELECT SUM(amount) FROM invoice_charges
                WHERE invoice_id=? AND charge_type='security_deposit'
                """, BigDecimal.class, invoiceId));
        boolean alreadyDeleted = Boolean.TRUE.equals(invoiceState.get("isDeleted"))
                || invoiceState.get("isDeleted") instanceof Number deleted && deleted.intValue() != 0;
        if (!alreadyDeleted && depositOnBilling.signum() > 0)
            requireBilledDepositNotBelowCredit(leaseId, billedSecurityDepositForLease(leaseId).subtract(depositOnBilling));
        // Keep the billing and payment history. The delete flag lets an admin restore it later.
        if (jdbc.update("UPDATE invoices SET is_deleted=TRUE WHERE invoice_id=? AND is_deleted=FALSE",invoiceId) > 0) {
            activityLog.record("billing_deleted", "Billing deleted", "invoice", invoiceId,
                    "Moved billing #" + invoiceId + " to Deleted Billings.");
        }
        return Map.of("message","Billing moved to deleted billings; payment history was retained");
    }

    @PostMapping("/billings/{invoiceId}/restore")
    @Transactional
    public Map<String,Object> restoreBilling(@PathVariable long invoiceId) {
        Map<String,Object> billing;
        try {
            billing=jdbc.queryForMap("SELECT i.amount_due AS total,i.due_date AS dueDate,COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=i.invoice_id AND p.status='confirmed'),0) AS paid FROM invoices i WHERE i.invoice_id=? AND i.is_deleted=TRUE FOR UPDATE",invoiceId);
        } catch(org.springframework.dao.EmptyResultDataAccessException ex) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Deleted billing was not found");
        }
        BigDecimal total=(BigDecimal)billing.get("total");
        BigDecimal paid=(BigDecimal)billing.get("paid");
        LocalDate dueDate=((java.sql.Date)billing.get("dueDate")).toLocalDate();
        String status=paid.compareTo(total)>=0?"paid":paid.signum()>0?"partially_paid":dueDate.isBefore(LocalDate.now())?"overdue":"unpaid";
        jdbc.update("UPDATE invoices SET is_deleted=FALSE,status=? WHERE invoice_id=?",status,invoiceId);
        activityLog.record("billing_restored", "Billing restored", "invoice", invoiceId,
                "Restored billing #%d with status %s.".formatted(invoiceId, status.replace('_', ' ')));
        return Map.of("message","Billing restored successfully","status",status);
    }

    @DeleteMapping("/leases/{leaseId}/billings/{invoiceId}")
    @Transactional
    public Map<String,Object> voidLeaseBilling(@PathVariable long leaseId,@PathVariable long invoiceId) {
        Integer belongs=jdbc.queryForObject("SELECT COUNT(*) FROM invoices WHERE invoice_id=? AND lease_id=?",Integer.class,invoiceId,leaseId);
        if(belongs==null||belongs==0)throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Billing was not found for this lease");
        return voidBilling(invoiceId);
    }

    @GetMapping("/leases/{leaseId}")
    public Map<String, Object> leaseDetails(@PathVariable long leaseId) {
        Map<String, Object> lease;
        try {
            lease = jdbc.queryForMap("""
                    SELECT l.lease_id AS id,l.tenant_id AS tenantId,l.room_id AS roomId,
                            DATE_FORMAT(l.start_date,'%Y-%m-%d') AS startDate,
                            DATE_FORMAT(l.end_date,'%Y-%m-%d') AS endDate,l.monthly_rent AS monthlyRent,
                           l.deposit_amount AS securityDeposit,l.advance_last_month_rent AS advanceLastMonthRent,
                           l.monthly_due_day AS monthlyDueDay,l.lease_status AS status,l.terms,
                           l.is_deleted AS isDeleted,tp.is_deleted AS tenantDeleted,
                           CONCAT(DATE_FORMAT(l.start_date,'%Y%m'),'-',LPAD(l.lease_id,5,'0')) AS leaseNumber,
                           GREATEST(1,TIMESTAMPDIFF(MONTH,l.start_date,CURRENT_DATE)+1) AS tenancyMonth,
                           tp.full_name AS tenantName,COALESCE(tp.contact_email,u.email) AS tenantEmail,tp.phone AS tenantPhone,tp.address AS tenantAddress,
                           r.room_code AS roomCode,
                           COALESCE(NULLIF(TRIM(r.name),''),CONCAT_WS(' - ',NULLIF(TRIM(r.building),''),COALESCE(NULLIF(TRIM(r.category),''),NULLIF(TRIM(r.floor),'')),CONCAT('Room ',r.room_code,CASE WHEN NULLIF(TRIM(r.room_number),'') IS NULL THEN '' ELSE CONCAT('-',TRIM(r.room_number)) END))) AS roomName
                    FROM leases l JOIN tenant_profiles tp ON tp.tenant_id=l.tenant_id
                    JOIN users u ON u.user_id=tp.user_id
                    JOIN rooms r ON r.room_id=l.room_id WHERE l.lease_id=?
                    """, leaseId);
        } catch (org.springframework.dao.EmptyResultDataAccessException ex) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Lease was not found");
        }
        lease.put("billings", jdbc.queryForList("""
                SELECT i.invoice_id AS id,i.invoice_number AS invoiceNumber,i.invoice_type AS type,
                       i.billing_period_start AS periodStart,i.billing_period_end AS periodEnd,
                       i.due_date AS dueDate,i.amount_due AS total,
                       COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=i.invoice_id AND p.status='confirmed'),0) AS amountPaid,
                       GREATEST(i.amount_due-COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=i.invoice_id AND p.status='confirmed'),0),0) AS balance,
                       i.status
                FROM invoices i WHERE i.lease_id=? AND i.status<>'void' AND i.is_deleted=FALSE ORDER BY i.due_date DESC,i.invoice_id DESC
                """, leaseId));
        lease.put("payments", jdbc.queryForList("""
                SELECT p.payment_id AS id,p.invoice_id AS invoiceId,i.invoice_number AS invoiceNumber,
                       i.billing_period_start AS periodStart,i.billing_period_end AS periodEnd,
                       'room_rent' AS paymentFor,NULL AS description,NULL AS coverageMonth,NULL AS notes,
                       p.amount,p.payment_method AS method,p.external_reference AS reference,
                       p.status,p.paid_at AS paidAt,
                       CASE p.recorded_by WHEN 'admin' THEN 'Admin' ELSE 'Staff-recorded' END AS source
                FROM payments p LEFT JOIN invoices i ON i.invoice_id=p.invoice_id
                WHERE i.lease_id=? AND p.status NOT IN ('void','superseded')
                ORDER BY COALESCE(p.paid_at,p.created_at) DESC,p.payment_id DESC
                """, leaseId));
        return lease;
    }

    @PutMapping("/leases/{leaseId}")
    @Transactional
    public Map<String, Object> updateLease(@PathVariable long leaseId, @Valid @RequestBody LeaseCreate request) {
        if (request.tenantId() == null || request.roomId() == null || request.startDate() == null || request.monthlyRent() == null)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Tenant, room, start date, and monthly rent are required");
        String status = blank(request.status()) ? "active" : request.status().toLowerCase();
        if ("active".equals(status)) {
            requireTenantWithoutActiveLease(request.tenantId(), leaseId);
            lockRoomWithLeaseSlot(request.roomId(), leaseId);
        }
        Map<String,Object> previous;
        try {
            previous = jdbc.queryForMap("""
                    SELECT tenant_id AS tenantId,room_id AS roomId,start_date AS startDate,end_date AS endDate,
                           monthly_rent AS monthlyRent,deposit_amount AS securityDeposit,advance_last_month_rent AS advanceLastMonthRent,
                           monthly_due_day AS monthlyDueDay,lease_status AS status,is_deleted AS isDeleted,terms
                    FROM leases WHERE lease_id=? FOR UPDATE
                    """, leaseId);
        } catch (org.springframework.dao.EmptyResultDataAccessException ex) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Lease was not found");
        }
        if (!"active".equals(previous.get("status")) || Boolean.TRUE.equals(previous.get("isDeleted"))
                || previous.get("isDeleted") instanceof Number deleted && deleted.intValue() != 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Restore this lease before editing it.");
        }
        requireLeaseAmountsWithinRoomRate(request.roomId(), request.monthlyRent(), nz(request.securityDeposit()));
        syncEditedLeaseBillings(leaseId, ((java.sql.Date) previous.get("startDate")).toLocalDate(),
                (BigDecimal) previous.get("monthlyRent"), request.monthlyRent(),
                (BigDecimal) previous.get("securityDeposit"), nz(request.securityDeposit()));
        int changed = jdbc.update("""
                UPDATE leases SET tenant_id=?,room_id=?,start_date=?,end_date=?,monthly_rent=?,deposit_amount=?,
                    advance_last_month_rent=?,monthly_due_day=?,lease_status=?,terms=?,
                    is_deleted=CASE WHEN ?='active' THEN FALSE ELSE is_deleted END WHERE lease_id=?
                """, request.tenantId(), request.roomId(), request.startDate(), request.endDate(), request.monthlyRent(),
                nz(request.securityDeposit()), nz(request.advanceLastMonthRent()), request.monthlyDueDay()==null?1:request.monthlyDueDay(),
                status, request.terms(), status, leaseId);
        if (changed == 0) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Lease was not found");
        syncBillingCoverageWithLease(leaseId, request.startDate(), request.endDate());
        jdbc.update("UPDATE bookings SET tenant_id=?,room_id=?,requested_move_in=?,requested_move_out=?,quoted_monthly_rate=? WHERE booking_id=(SELECT booking_id FROM leases WHERE lease_id=?)",
                request.tenantId(), request.roomId(), request.startDate(), request.endDate(), request.monthlyRent(), leaseId);
        jdbc.update("UPDATE rooms SET status=CASE WHEN room_id=? AND ?='active' THEN 'occupied' WHEN status='occupied' AND NOT EXISTS (SELECT 1 FROM leases WHERE room_id=rooms.room_id AND lease_status='active') THEN 'available' ELSE status END WHERE room_id IN (?,(SELECT room_id FROM leases WHERE lease_id=?))",
                request.roomId(), status, request.roomId(), leaseId);
        String fields = changedFields(previous, "tenantId", request.tenantId(), "roomId", request.roomId(),
                "startDate", request.startDate(), "endDate", request.endDate(), "monthlyRent", request.monthlyRent(),
                "securityDeposit", nz(request.securityDeposit()), "advanceLastMonthRent", nz(request.advanceLastMonthRent()),
                "monthlyDueDay", request.monthlyDueDay() == null ? 1 : request.monthlyDueDay(), "status", status, "terms", request.terms());
        activityLog.record("lease_updated", "Lease updated", "lease", leaseId,
                "Saved lease #%d for tenant #%d in room #%d at ₱%s monthly with %s status.%s".formatted(
                        leaseId, request.tenantId(), request.roomId(), request.monthlyRent().toPlainString(), status, fields));
        return Map.of("leaseId", leaseId);
    }

    @PostMapping("/leases/{leaseId}/restore")
    @Transactional
    public Map<String,Object> restoreLease(@PathVariable long leaseId, @Valid @RequestBody LeaseRestore request) {
        Map<String,Object> lease = jdbc.queryForList("""
                SELECT tenant_id AS tenantId,room_id AS roomId,lease_status AS status,is_deleted AS isDeleted,
                       start_date AS startDate,monthly_rent AS monthlyRent,deposit_amount AS securityDeposit
                FROM leases WHERE lease_id=? FOR UPDATE
                """, leaseId).stream().findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Lease was not found"));
        if (!List.of("ended","terminated").contains(lease.get("status"))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Only ended leases can be restored.");
        }
        if (request.monthlyDueDay() > 31)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Monthly due day must be between 1 and 31.");
        if (request.endDate() != null && request.endDate().isBefore(request.startDate()))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "End date must be on or after start date.");
        if (request.endDate() != null && !request.endDate().isAfter(LocalDate.now(ZoneId.of("Asia/Manila"))))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "To restore this lease, choose an end date after today.");
        String status = request.status().strip().toLowerCase(Locale.ROOT);
        if (!"active".equals(status))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Restored leases must be active.");
        long oldRoomId = ((Number) lease.get("roomId")).longValue();
        requireTenantWithoutActiveLease(request.tenantId(), leaseId);
        lockRoomWithLeaseSlot(request.roomId(), null);
        requireLeaseAmountsWithinRoomRate(request.roomId(), request.monthlyRent(), request.securityDeposit());

        int restored = 0;
        if (Boolean.TRUE.equals(lease.get("isDeleted"))
                || lease.get("isDeleted") instanceof Number deleted && deleted.intValue() != 0) {
            List<Long> archived = jdbc.queryForList("""
                    SELECT CAST(details_json->>'$.invoiceId' AS UNSIGNED) FROM audit_logs
                    WHERE entity_type='lease' AND entity_id=? AND action='lease_billing_archived'
                      AND audit_log_id>COALESCE((SELECT MAX(restored.audit_log_id) FROM audit_logs restored
                          WHERE restored.entity_type='lease' AND restored.entity_id=? AND restored.action='admin_lease_restored'),0)
                    """, Long.class, leaseId, leaseId);
            boolean tracked = Boolean.TRUE.equals(jdbc.queryForObject("""
                    SELECT EXISTS(SELECT 1 FROM audit_logs WHERE entity_type='lease' AND entity_id=?
                        AND action='lease_archive_tracked'
                        AND audit_log_id>COALESCE((SELECT MAX(restored.audit_log_id) FROM audit_logs restored
                            WHERE restored.entity_type='lease' AND restored.entity_id=? AND restored.action='admin_lease_restored'),0))
                    """, Boolean.class, leaseId, leaseId));
            if (!tracked) {
                // Older deletions had no invoice list. Restore their unpaid archived invoices.
                archived = jdbc.queryForList("""
                        SELECT i.invoice_id FROM invoices i WHERE i.lease_id=? AND i.is_deleted=TRUE
                          AND i.status IN ('unpaid','overdue')
                          AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id=i.invoice_id)
                        ORDER BY i.invoice_id FOR UPDATE
                        """, Long.class, leaseId);
            }
            for (Long invoiceId : archived) {
                if (!jdbc.queryForList("""
                        SELECT invoice_id FROM invoices WHERE invoice_id=? AND lease_id=? AND is_deleted=TRUE FOR UPDATE
                        """, Long.class, invoiceId, leaseId).isEmpty()) {
                    restoreBilling(invoiceId);
                    restored++;
                }
            }
        }
        syncEditedLeaseBillings(leaseId, ((java.sql.Date) lease.get("startDate")).toLocalDate(),
                (BigDecimal) lease.get("monthlyRent"), request.monthlyRent(),
                (BigDecimal) lease.get("securityDeposit"), request.securityDeposit());
        jdbc.update("""
                UPDATE leases SET tenant_id=?,room_id=?,start_date=?,end_date=?,lease_status=?,monthly_rent=?,deposit_amount=?,
                    advance_last_month_rent=?,monthly_due_day=?,terms=?,is_deleted=FALSE WHERE lease_id=?
                """, request.tenantId(), request.roomId(), request.startDate(), request.endDate(), status, request.monthlyRent(),
                request.securityDeposit(), request.advanceLastMonthRent(), request.monthlyDueDay(), request.terms(), leaseId);
        syncBillingCoverageWithLease(leaseId, request.startDate(), request.endDate());
        jdbc.update("UPDATE bookings SET tenant_id=?,room_id=?,requested_move_in=?,requested_move_out=?,quoted_monthly_rate=? WHERE booking_id=(SELECT booking_id FROM leases WHERE lease_id=?)",
                request.tenantId(), request.roomId(), request.startDate(), request.endDate(), request.monthlyRent(), leaseId);
        jdbc.update("UPDATE rooms SET status='occupied' WHERE room_id=?", request.roomId());
        if (oldRoomId != request.roomId())
            jdbc.update("UPDATE rooms SET status='available' WHERE room_id=? AND status='occupied' AND NOT EXISTS (SELECT 1 FROM leases WHERE room_id=? AND lease_status='active' AND is_deleted=FALSE)", oldRoomId, oldRoomId);
        activityLog.record("admin_lease_restored", "Lease restored", "lease", leaseId,
                "Restored lease #%d as %s with dates %s to %s and %d archived billing(s).".formatted(
                        leaseId, status, request.startDate(), request.endDate(), restored));
        return Map.of("leaseId", leaseId, "restoredBillings", restored);
    }

    private void syncBillingCoverageWithLease(long leaseId, LocalDate start, LocalDate end) {
        List<Map<String,Object>> invoices = jdbc.queryForList("""
                SELECT invoice_id AS id,invoice_number AS invoiceNumber,
                       billing_period_start AS periodStart
                FROM invoices WHERE lease_id=? FOR UPDATE
                """, leaseId);
        for (Map<String,Object> invoice : invoices) {
            java.sql.Date savedStart = (java.sql.Date)invoice.get("periodStart");
            LocalDate fallback = savedStart==null?start:savedStart.toLocalDate();
            YearMonth month = YearMonth.from(invoiceMonthStart((String)invoice.get("invoiceNumber"),fallback));
            BillingCoverage coverage = monthlyBillingCoverage(start,end,month);
            jdbc.update("""
                    UPDATE invoices SET billing_period_start=?,billing_period_end=?
                    WHERE invoice_id=? AND (NOT (billing_period_start <=> ?)
                                          OR NOT (billing_period_end <=> ?))
                    """, coverage.start(),coverage.end(),invoice.get("id"),coverage.start(),coverage.end());
        }
    }

    @DeleteMapping("/leases/{leaseId}")
    @Transactional
    public Map<String, Object> deleteLease(@PathVariable long leaseId) {
        return archiveLease(leaseId, false);
    }

    private Map<String, Object> archiveLease(long leaseId, boolean removingOccupant) {
        Map<String,Object> lease;
        try { lease=jdbc.queryForMap("SELECT room_id AS roomId,lease_status AS status FROM leases WHERE lease_id=? FOR UPDATE",leaseId); }
        catch (org.springframework.dao.EmptyResultDataAccessException ex) { throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Lease was not found"); }
        List<Map<String,Object>> billings = jdbc.queryForList(BILLING_DELETION_STATE
                + "WHERE i.lease_id=? AND i.is_deleted=FALSE ORDER BY i.invoice_id FOR UPDATE", leaseId);
        for (var billing : billings) {
            requireBillingNotPartiallyPaid(billing, true);
        }
        int changed = jdbc.update("UPDATE leases SET lease_status=CASE WHEN lease_status='active' THEN 'terminated' ELSE lease_status END,is_deleted=TRUE WHERE lease_id=? AND is_deleted=FALSE", leaseId);
        if (changed > 0) {
            jdbc.update("INSERT INTO audit_logs (action,entity_type,entity_id) VALUES ('lease_archive_tracked','lease',?)", leaseId);
            for (var billing : billings) {
                long invoiceId = ((Number) billing.get("id")).longValue();
                if (removingOccupant) {
                    BigDecimal paid = (BigDecimal) billing.get("paid");
                    if (paid.signum() == 0 && List.of("unpaid", "overdue").contains(billing.get("status"))) {
                        archiveLeaseBilling(leaseId, invoiceId);
                    }
                    continue;
                }
                List<BillingPaymentAllocation> history = billingPaymentAllocations(invoiceId, true, true);
                if (history.isEmpty()) {
                    if (!List.of("paid", "partially_paid").contains(billing.get("status"))) {
                        archiveLeaseBilling(leaseId, invoiceId);
                    }
                } else {
                    removeUnpaidChargesOnLeaseDeletion(invoiceId, history);
                }
            }
            jdbc.update("UPDATE rooms SET status='available' WHERE room_id=? AND NOT EXISTS (SELECT 1 FROM leases WHERE room_id=? AND lease_status='active')",lease.get("roomId"),lease.get("roomId"));
            activityLog.record("lease_deleted", "Lease deleted", "lease", leaseId,
                    "Marked lease #%d as terminated and deleted for room #%s.".formatted(leaseId, lease.get("roomId")));
        }
        if (!"active".equals(lease.get("status"))) {
            if (jdbc.update("""
                    INSERT INTO audit_logs (action,entity_type,entity_id)
                    SELECT 'lease_hidden','lease',? WHERE NOT EXISTS (
                        SELECT 1 FROM audit_logs hidden
                        WHERE hidden.action='lease_hidden' AND hidden.entity_type='lease' AND hidden.entity_id=?
                          AND hidden.audit_log_id>COALESCE((
                              SELECT MAX(restored.audit_log_id) FROM audit_logs restored
                              WHERE restored.action='admin_lease_restored' AND restored.entity_type='lease'
                                AND restored.entity_id=?),0))
                    """, leaseId, leaseId, leaseId) > 0) {
                activityLog.record("lease_deleted", "Lease deleted", "lease", leaseId,
                        "Removed ended lease #" + leaseId + " from the lease list.");
            }
            return Map.of("message","Ended lease removed from the list; financial history retained");
        }
        return Map.of("message","Lease deleted and linked billings updated");
    }

    private void archiveLeaseBilling(long leaseId, long invoiceId) {
        voidBilling(invoiceId);
        jdbc.update("""
                INSERT INTO audit_logs (action,entity_type,entity_id,details_json)
                VALUES ('lease_billing_archived','lease',?,JSON_OBJECT('invoiceId',?))
                """, leaseId, invoiceId);
    }

    private void removeUnpaidChargesOnLeaseDeletion(long invoiceId, List<BillingPaymentAllocation> history) {
        if (history.stream().anyMatch(allocation -> allocation.unallocated())) return;

        Map<String,Object> billing = jdbc.queryForMap("""
                SELECT i.amount_due AS total, i.status,
                       COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=i.invoice_id AND p.status='confirmed'),0) AS paid
                FROM invoices i WHERE i.invoice_id=?
                """, invoiceId);
        BigDecimal previousTotal = (BigDecimal) billing.get("total");
        BigDecimal paid = (BigDecimal) billing.get("paid");
        if (paid.compareTo(previousTotal) >= 0 || "paid".equals(billing.get("status"))) return;

        var unpaidCharges = jdbc.query("""
                SELECT charge_id,amount FROM invoice_charges WHERE invoice_id=? ORDER BY charge_id FOR UPDATE
                """, (row, index) -> Map.entry(row.getLong("charge_id"), row.getBigDecimal("amount")), invoiceId)
                .stream().filter(charge -> history.stream().noneMatch(payment -> payment.appliesTo(charge.getKey())))
                .toList();
        if (unpaidCharges.isEmpty()) return;

        BigDecimal removedAmount = unpaidCharges.stream()
                .map(entry -> entry.getValue())
                .reduce(BigDecimal.ZERO, (subtotal, addend) -> subtotal.add(addend));
        BigDecimal updatedTotal = previousTotal.subtract(removedAmount);
        if (updatedTotal.compareTo(paid) < 0) return;

        for (var charge : unpaidCharges) {
            jdbc.update("DELETE FROM invoice_charges WHERE invoice_id=? AND charge_id=?", invoiceId, charge.getKey());
        }
        jdbc.update("""
                UPDATE invoices SET amount_due=?,status=CASE WHEN status='void' THEN status
                    WHEN ?>=? AND ?>0 THEN 'paid' ELSE status END WHERE invoice_id=?
                """, updatedTotal, paid, updatedTotal, paid, invoiceId);
        jdbc.update("INSERT INTO invoice_corrections (invoice_id,previous_total,corrected_total,reason) VALUES (?,?,?,?)",
                invoiceId, previousTotal, updatedTotal, "Unpaid charges removed when the lease was deleted.");
        activityLog.record("billing_updated", "Billing updated", "invoice", invoiceId,
                "Removed %d unpaid charge(s) from billing #%d when its lease was deleted."
                        .formatted(unpaidCharges.size(), invoiceId));
    }

    @PostMapping("/leases/{leaseId}/billings")
    @Transactional
    public Map<String,Object> createLeaseBilling(@PathVariable long leaseId, @Valid @RequestBody(required=false) BillingCreate request) {
        if(request!=null){
            if(request.leaseId()!=null&&request.leaseId()!=leaseId)
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"The selected lease does not match this billing route");
            return saveBilling(request);
        }
        Map<String,Object> lease;
        try { lease=jdbc.queryForMap("SELECT start_date AS startDate,end_date AS endDate,monthly_rent AS monthlyRent,lease_status AS status FROM leases WHERE lease_id=? AND is_deleted=FALSE FOR UPDATE",leaseId); }
        catch (org.springframework.dao.EmptyResultDataAccessException ex) { throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Lease was not found"); }
        if (!"active".equals(lease.get("status"))) throw new ResponseStatusException(HttpStatus.CONFLICT,"Only active leases can be billed");
        LocalDate leaseStart=((java.sql.Date)lease.get("startDate")).toLocalDate();
        YearMonth period=nextLeaseBillingMonth(leaseId,leaseStart);
        LocalDate dueDate=period.equals(YearMonth.from(leaseStart))?leaseStart:period.atDay(1);
        java.sql.Date leaseEnd=(java.sql.Date)lease.get("endDate");
        BillingCoverage coverage=monthlyBillingCoverage(leaseStart,
                leaseEnd==null?null:leaseEnd.toLocalDate(),period);
        if (leaseEnd!=null && coverage.start().isAfter(leaseEnd.toLocalDate()))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"The lease has no remaining billing period");
        String invoiceNumber="BILL-"+period.toString().replace("-","")+"-"+randomHex(3).toUpperCase();
        BigDecimal total=(BigDecimal)lease.get("monthlyRent");
        KeyHolder key=new GeneratedKeyHolder();
        jdbc.update(connection->{var ps=connection.prepareStatement("INSERT INTO invoices (lease_id,invoice_number,invoice_type,billing_period_start,billing_period_end,amount_due,due_date,status) VALUES (?,?, 'rent',?,?,?,?, 'unpaid')",Statement.RETURN_GENERATED_KEYS);ps.setLong(1,leaseId);ps.setString(2,invoiceNumber);ps.setDate(3,java.sql.Date.valueOf(coverage.start()));ps.setDate(4,java.sql.Date.valueOf(coverage.end()));ps.setBigDecimal(5,total);ps.setDate(6,java.sql.Date.valueOf(dueDate));return ps;},key);
        long invoiceId = generatedId(key);
        logBillingCreated(invoiceId, invoiceNumber, leaseId, total);
        return Map.of("invoiceId",invoiceId,"invoiceNumber",invoiceNumber);
    }

    private void logBillingCreated(long invoiceId, String invoiceNumber, long leaseId, BigDecimal total) {
        activityLog.record("billing_created", "Billing created", "invoice", invoiceId,
                "Created billing #%d (%s) for lease #%d with a total of ₱%s."
                        .formatted(invoiceId, invoiceNumber, leaseId, total.toPlainString()));
    }

    private void addChangedSection(List<String> sections, String section, Map<String,Object> current, Object... fields) {
        String changes = changedFields(current, fields);
        if (!changes.isEmpty()) sections.add(section + ":" + changes);
    }

    private String changedFields(Map<String,Object> current, Object... fields) {
        List<String> changed = new java.util.ArrayList<>();
        for (int index = 0; index < fields.length; index += 2) {
            String name = (String) fields[index];
            Object before = current.get(name);
            Object after = fields[index + 1];
            boolean same = Objects.toString(before, "").equals(Objects.toString(after, ""));
            if (before instanceof Number && after instanceof Number) {
                same = new BigDecimal(before.toString()).compareTo(new BigDecimal(after.toString())) == 0;
            } else if (before instanceof Number numeric && after instanceof Boolean flag) {
                same = (numeric.intValue() != 0) == flag;
            }
            if (!same) changed.add(name.replaceAll("([a-z])([A-Z])", "$1 $2").toLowerCase(Locale.ROOT));
        }
        return changed.isEmpty() ? "" : " Changed " + String.join(", ", changed) + ".";
    }

    @PostMapping("/leases/{leaseId}/payments")
    @Transactional
    public Map<String,Object> recordLeasePayment(@PathVariable long leaseId,@Valid @RequestBody PaymentRecord request) {
        requirePaymentReference(request.paymentMethod(), request.externalReference());
        return recordLeasePayment(leaseId, request, null);
    }

    @PostMapping("/leases/{leaseId}/billings/{invoiceId}/payments")
    @Transactional
    public Map<String,Object> recordBillingPayment(@PathVariable long leaseId, @PathVariable long invoiceId,
            @Valid @RequestBody BillingPayment request) {
        requirePaymentReference(request.paymentMethod(), request.externalReference());
        if ("other".equalsIgnoreCase(request.paymentMethod().strip()) && blank(request.description()))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter a description for the Other payment method");
        return recordLeasePayment(leaseId, new PaymentRecord(invoiceId, request.amount(), request.paymentMethod(),
                request.externalReference(), request.paidDate(), "billing",
                "other".equalsIgnoreCase(request.paymentMethod().strip()) ? nullIfBlank(request.description()) : null,
                request.coverageMonth(), null), null);
    }

    @GetMapping("/leases/{leaseId}/deposit-credit")
    public Map<String,Object> depositCredit(@PathVariable long leaseId,
            @RequestParam(name="invoiceId",required=false) Long invoiceId) {
        BigDecimal available = availableLeaseDepositCredit(leaseId);
        if (invoiceId != null) {
            Long owner = jdbc.queryForObject("SELECT lease_id FROM invoices WHERE invoice_id=?", Long.class, invoiceId);
            if (owner == null || owner != leaseId)
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Billing does not belong to this lease.");
            available = available.min(remainingRentForDepositCredit(invoiceId));
        }
        return Map.of("available", available);
    }

    private BigDecimal availableLeaseDepositCredit(long leaseId) {
        BigDecimal billedDeposit = billedSecurityDepositForLease(leaseId);
        BigDecimal applied = nz(jdbc.queryForObject("""
                SELECT SUM(amount) FROM payments
                WHERE lease_id=? AND payment_method='security_deposit_credit' AND status='confirmed'
                """, BigDecimal.class, leaseId));
        return billedDeposit.subtract(applied).max(BigDecimal.ZERO);
    }

    private BigDecimal billedSecurityDepositForLease(long leaseId) {
        return nz(jdbc.queryForObject("""
                SELECT SUM(c.amount) FROM invoice_charges c
                JOIN invoices i ON i.invoice_id=c.invoice_id
                WHERE i.lease_id=? AND i.is_deleted=FALSE AND i.status<>'void'
                  AND c.charge_type='security_deposit'
                """, BigDecimal.class, leaseId));
    }

    private void requireBilledDepositNotBelowCredit(long leaseId, BigDecimal nextBilledDeposit) {
        BigDecimal applied = nz(jdbc.queryForObject("""
                SELECT SUM(amount) FROM payments
                WHERE lease_id=? AND payment_method='security_deposit_credit' AND status='confirmed'
                """, BigDecimal.class, leaseId));
        if (nextBilledDeposit.compareTo(applied) < 0)
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "The billed security deposit cannot be reduced below credit already applied to billings.");
    }

    private BigDecimal remainingRentForDepositCredit(long invoiceId) {
        String snapshot = billingItemsSnapshot(invoiceId, List.of(), new BigDecimal("9999999999.99"));
        if (snapshot == null) return BigDecimal.ZERO;
        try {
            List<Map<String,Object>> items = JSON.readValue(snapshot, new TypeReference<>() {});
            return items.stream().map(item -> new BigDecimal(item.get("appliedAmount").toString()))
                    .reduce(BigDecimal.ZERO, (subtotal, addend) -> subtotal.add(addend));
        } catch (JacksonException | NumberFormatException ex) {
            throw new IllegalStateException("Could not read the remaining rent for deposit credit", ex);
        }
    }

    private void requirePaymentReference(String method, String reference) {
        // Reference numbers are optional for every supported payment method.
    }

    private Map<String,Object> recordLeasePayment(long leaseId, PaymentRecord request,
            List<Long> snapshotChargeIds) {
        if(request.amount()==null||request.amount().compareTo(BigDecimal.ZERO)<=0)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Enter a payment amount");
        String paymentFor=blank(request.paymentFor())?"room_rent":request.paymentFor().toLowerCase();
        if(!List.of("billing","room_rent","wifi","water","electric","security_deposit","other").contains(paymentFor))throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Unsupported payment purpose");
        if("other".equals(paymentFor)&&blank(request.description()))throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Enter a description for other payments");
        Map<String,Object> invoice=null;
        LocalDate coverageMonth = request.coverageMonth();
        if(request.invoiceId()!=null){
            try { invoice=jdbc.queryForMap("SELECT i.amount_due AS amountDue,i.lease_id AS leaseId,i.invoice_number AS invoiceNumber,DATE_FORMAT(i.billing_period_start,'%Y-%m-%d') AS periodStart,COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=i.invoice_id AND p.status='confirmed'),0) AS paid FROM invoices i WHERE i.invoice_id=? AND i.status<>'void' AND i.is_deleted=FALSE FOR UPDATE",request.invoiceId()); }
            catch(org.springframework.dao.EmptyResultDataAccessException ex){throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Invoice was not found");}
            if(((Number)invoice.get("leaseId")).longValue()!=leaseId)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invoice does not belong to this lease");
            BigDecimal balance=((BigDecimal)invoice.get("amountDue")).subtract((BigDecimal)invoice.get("paid"));
            if(request.amount().compareTo(balance)>0)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Payment exceeds the remaining invoice balance");
            if ("billing".equals(paymentFor) && coverageMonth == null && invoice.get("periodStart") instanceof String date) {
                coverageMonth = invoiceMonthStart((String)invoice.get("invoiceNumber"), LocalDate.parse(date));
            }
        }
        long tenantId=Objects.requireNonNull(jdbc.queryForObject("SELECT tenant_id FROM leases WHERE lease_id=?",Long.class,leaseId), "Lease has no tenant");
        String method=blank(request.paymentMethod())?"cash":request.paymentMethod().toLowerCase();
        if(!List.of("cash","bank_transfer","gcash","maya","cheque","direct_to_owner","other","security_deposit_credit").contains(method))throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Unsupported payment method");
        if ("security_deposit_credit".equals(method)) {
            if (request.invoiceId() == null || !"billing".equals(paymentFor))
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                        "Security deposit credit must be applied to an outstanding billing.");
            jdbc.queryForList("SELECT lease_id FROM leases WHERE lease_id=? FOR UPDATE", Long.class, leaseId);
            BigDecimal available = availableLeaseDepositCredit(leaseId)
                    .min(remainingRentForDepositCredit(request.invoiceId()));
            if (request.amount().compareTo(available) > 0)
                throw new ResponseStatusException(HttpStatus.CONFLICT,
                        "Security deposit credit exceeds the security deposit billed on this lease or the unpaid rent on this billing.");
        }
        LocalDate paidDate = request.paidDate() == null ? LocalDate.now() : request.paidDate();
        java.sql.Timestamp paidAt=java.sql.Timestamp.valueOf(paidDate.atStartOfDay());
        KeyHolder paymentKey=new GeneratedKeyHolder();
        var auth = org.springframework.security.core.context.SecurityContextHolder.getContext().getAuthentication();
        String recordedBy;
        if (auth != null && auth.getAuthorities().stream().anyMatch(a -> "ROLE_ADMIN".equals(a.getAuthority()))) {
            recordedBy = "admin";
        } else if (auth != null && auth.getAuthorities().stream().anyMatch(a -> "ROLE_STAFF".equals(a.getAuthority()))) {
            recordedBy = "staff_recorded";
        } else {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "A workspace account is required to record a payment.");
        }
        String billItemsSnapshot = "billing".equals(paymentFor)
                ? billingItemsSnapshot(request.invoiceId(), "security_deposit_credit".equals(method) ? List.of() : snapshotChargeIds, request.amount())
                : null;
        java.sql.Date coverageDate = coverageMonth == null ? null : java.sql.Date.valueOf(coverageMonth);
        boolean generatedReference = blank(request.externalReference())
                && List.of("cash", "direct_to_owner", "security_deposit_credit").contains(method);
        boolean inserted = false;
        for (int attempt = 0; attempt < 20 && !inserted; attempt++) {
            String reference = generatedReference
                    ? String.format(Locale.ROOT, "%04d %03d %04d", secureRandom.nextInt(10000),
                            secureRandom.nextInt(1000), secureRandom.nextInt(10000))
                    : blank(request.externalReference()) ? null : request.externalReference();
            if (generatedReference && Boolean.TRUE.equals(jdbc.queryForObject(
                    "SELECT EXISTS(SELECT 1 FROM payments WHERE external_reference=?)", Boolean.class, reference))) {
                continue;
            }
            try {
                jdbc.update(connection->{var ps=connection.prepareStatement("INSERT INTO payments (invoice_id,lease_id,tenant_id,payment_for,description,bill_items_snapshot,coverage_month,notes,amount,payment_method,external_reference,generated_reference,status,paid_at,recorded_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'confirmed',?,?)",Statement.RETURN_GENERATED_KEYS);if(request.invoiceId()==null)ps.setNull(1,java.sql.Types.BIGINT);else ps.setLong(1,request.invoiceId());ps.setLong(2,leaseId);ps.setLong(3,tenantId);ps.setString(4,paymentFor);ps.setString(5,request.description());ps.setString(6,billItemsSnapshot);ps.setDate(7,coverageDate);ps.setString(8,request.notes());ps.setBigDecimal(9,request.amount());ps.setString(10,method);ps.setString(11,reference);ps.setString(12,generatedReference ? reference : null);ps.setTimestamp(13,paidAt);ps.setString(14,recordedBy);return ps;},paymentKey);
                inserted = true;
            } catch (DuplicateKeyException ex) {
                if (!generatedReference) throw ex;
            }
        }
        if (!inserted) throw new ResponseStatusException(HttpStatus.CONFLICT,
                "Could not generate a unique payment reference. Try again.");
        long paymentId=generatedId(paymentKey);
        String invoiceStatus="unlinked";
        if(invoice!=null){
            BigDecimal newPaid=((BigDecimal)invoice.get("paid")).add(request.amount());
            invoiceStatus=newPaid.compareTo((BigDecimal)invoice.get("amountDue"))>=0?"paid":"partially_paid";
            jdbc.update("UPDATE invoices SET status=? WHERE invoice_id=?",invoiceStatus,request.invoiceId());
        }
        String payload=paymentId+"|"+request.invoiceId()+"|"+leaseId+"|"+tenantId+"|"+request.amount().toPlainString()+"|"+method+"|"+paidAt+"|"+paymentFor+"|"+request.description()+"|"+coverageMonth;
        appendPaymentLedgerEvent(paymentId,payload,"payment",null);
        String tenantName = jdbc.queryForObject(
                "SELECT full_name FROM tenant_profiles WHERE tenant_id=?", String.class, tenantId);
        String destination = request.invoiceId() == null
                ? "lease #" + leaseId : tenantName + "'s billing";
        activityLog.record("payment_recorded", "Payment recorded", "payment", paymentId,
                "Recorded payment #%d of ₱%s via %s on %s for %s%s.".formatted(paymentId, request.amount().toPlainString(),
                        method.replace('_', ' '), paidDate, destination,
                        "billing".equals(paymentFor) ? "" : " (" + paymentFor.replace('_', ' ') + ")"));
        return Map.of("message","Payment recorded","invoiceStatus",invoiceStatus);
    }
    private void appendPaymentLedgerEvent(long paymentId, String payload, String transactionType, BigDecimal previousAmount) {
        List<Map<String,Object>> previous = jdbc.queryForList(
                "SELECT block_height AS height,block_hash AS hash FROM ledger_blocks ORDER BY block_height DESC LIMIT 1 FOR UPDATE");
        long height = previous.isEmpty() ? 1 : ((Number) previous.get(0).get("height")).longValue() + 1;
        String previousHash = previous.isEmpty() ? null : (String) previous.get(0).get("hash");
        long actor = activityLog.actorId();
        LocalDateTime time = LocalDateTime.now(ZoneId.of("Asia/Manila")).truncatedTo(ChronoUnit.SECONDS);
        String payloadHash = sha256(payload);
        String blockHash = sha256(height + "|" + Objects.toString(previousHash, "") + "|" + payloadHash + "|" + time);
        KeyHolder blockKey = new GeneratedKeyHolder();
        jdbc.update(connection -> {
            var statement = connection.prepareStatement("""
                    INSERT INTO ledger_blocks
                        (block_height,previous_block_hash,merkle_root,block_hash,created_at)
                    VALUES (?,?,?,?,?)
                    """, Statement.RETURN_GENERATED_KEYS);
            statement.setLong(1, height);
            statement.setString(2, previousHash);
            statement.setString(3, payloadHash);
            statement.setString(4, blockHash);
            statement.setObject(5, time);
            return statement;
        }, blockKey);
        long blockId = generatedId(blockKey);
        KeyHolder transactionKey = new GeneratedKeyHolder();
        jdbc.update(connection -> {
            var statement = connection.prepareStatement("""
                    INSERT INTO ledger_transactions
                        (block_id,payment_id,transaction_type,payload_hash,transaction_hash,recorded_at,
                         recorded_by_user_id)
                    VALUES (?,?,?,?,?,?,?)
                    """, Statement.RETURN_GENERATED_KEYS);
            statement.setLong(1, blockId);
            statement.setLong(2, paymentId);
            statement.setString(3, transactionType);
            statement.setString(4, payloadHash);
            statement.setString(5, sha256(blockHash + "|" + payloadHash));
            statement.setObject(6, time);
            statement.setLong(7, actor);
            return statement;
        }, transactionKey);
        long transactionId = generatedId(transactionKey);
        saveLedgerPaymentAmount(transactionId, paymentId);
        freezeLedgerDetails("lt.ledger_transaction_id", transactionId, previousAmount);
    }

    private void saveLedgerPaymentAmount(long transactionId, long paymentId) {
        jdbc.update("""
                INSERT INTO audit_logs (action,entity_type,entity_id,details_json)
                SELECT 'payment_amount_recorded','ledger_transaction',?,JSON_OBJECT('amount',p.amount)
                FROM payments p WHERE p.payment_id=?
                """, transactionId, paymentId);
    }

    private Long insertBillingCharge(long invoiceId, String description, String type, BigDecimal amount) {
        KeyHolder key = new GeneratedKeyHolder();
        jdbc.update(connection -> {
            var statement = connection.prepareStatement(
                    "INSERT INTO invoice_charges (invoice_id,description,charge_type,amount) VALUES (?,?,?,?)",
                    Statement.RETURN_GENERATED_KEYS);
            statement.setLong(1, invoiceId);
            statement.setString(2, description);
            statement.setString(3, type);
            statement.setBigDecimal(4, amount);
            return statement;
        }, key);
        return generatedId(key);
    }

    private String billingItemsSnapshot(Long invoiceId, List<Long> requestedChargeIds,
            BigDecimal paymentAmount) {
        if (invoiceId == null) return null;
        try {
            Map<String,Object> invoice = jdbc.queryForMap(requireNonNull("""
                    SELECT i.invoice_type AS type,
                           GREATEST(i.amount_due-%s-(%s),0) AS rentDue
                    FROM invoices i JOIN leases l ON l.lease_id=i.lease_id
                    WHERE i.invoice_id=?
                    """.formatted(BILLED_CHARGES, BILLED_LEGACY_DEPOSIT)), invoiceId);
            List<Map<String,Object>> charges = jdbc.queryForList("""
                    SELECT charge_id AS chargeId,charge_type AS type,description,amount
                    FROM invoice_charges WHERE invoice_id=? ORDER BY charge_id
                    """, invoiceId);
            Map<Long,BigDecimal> previouslyApplied = new java.util.HashMap<>();
            BigDecimal previouslyAppliedToRent = BigDecimal.ZERO;
            List<String> priorSnapshots = jdbc.queryForList(
                    "SELECT bill_items_snapshot FROM payments WHERE invoice_id=? AND status='confirmed' AND bill_items_snapshot IS NOT NULL",
                    String.class, invoiceId);
            for (String priorSnapshot : priorSnapshots) {
                List<Map<String,Object>> priorItems = JSON.readValue(priorSnapshot,
                        new TypeReference<List<Map<String,Object>>>() {});
                for (Map<String,Object> priorItem : priorItems) {
                    Object appliedValue = priorItem.get("appliedAmount");
                    BigDecimal applied = appliedValue instanceof Number numeric
                            ? new BigDecimal(numeric.toString())
                            : new BigDecimal(String.valueOf(priorItem.get("amount")));
                    if ("room_rent".equals(priorItem.get("type"))) {
                        previouslyAppliedToRent = previouslyAppliedToRent.add(applied);
                    } else if (priorItem.get("chargeId") instanceof Number number) {
                        previouslyApplied.merge(number.longValue(), applied, (left, right) -> left.add(right));
                    }
                }
            }
            java.util.Set<Long> requestedIds = requestedChargeIds == null
                    ? null
                    : new java.util.HashSet<>(requestedChargeIds);
            List<Map<String,Object>> candidates = new java.util.ArrayList<>();
            for (Map<String,Object> item : charges) {
                long id = ((Number) item.get("chargeId")).longValue();
                if (requestedIds != null && !requestedIds.contains(id)) continue;
                BigDecimal amount = (BigDecimal) item.get("amount");
                BigDecimal remaining = amount.subtract(previouslyApplied.getOrDefault(id, BigDecimal.ZERO))
                        .max(BigDecimal.ZERO);
                Map<String,Object> candidate = new LinkedHashMap<>();
                candidate.put("chargeId", id);
                candidate.put("type", item.get("type"));
                candidate.put("description", item.get("description"));
                candidate.put("amount", amount);
                candidate.put("remaining", remaining);
                candidates.add(candidate);
            }
            if ("rent".equalsIgnoreCase(String.valueOf(invoice.get("type")))) {
                BigDecimal rentAmount = (BigDecimal) invoice.get("rentDue");
                BigDecimal remainingRent = rentAmount.subtract(previouslyAppliedToRent).max(BigDecimal.ZERO);
                if (remainingRent.signum() > 0) {
                    Map<String,Object> rentCandidate = new LinkedHashMap<>();
                    rentCandidate.put("type", "room_rent");
                    rentCandidate.put("description", "Monthly Rent");
                    rentCandidate.put("amount", rentAmount);
                    rentCandidate.put("remaining", remainingRent);
                    candidates.add(rentCandidate);
                }
            }
            List<Map<String,Object>> selected = selectPaymentCharges(candidates, paymentAmount);
            List<Map<String,Object>> items = new java.util.ArrayList<>();
            for (Map<String,Object> item : selected) {
                Map<String,Object> savedItem = new LinkedHashMap<>();
                if (item.get("chargeId") != null) savedItem.put("chargeId", item.get("chargeId"));
                savedItem.put("type", item.get("type"));
                savedItem.put("description", item.get("description"));
                savedItem.put("amount", item.get("amount"));
                savedItem.put("appliedAmount", item.get("appliedAmount"));
                items.add(savedItem);
            }
            return JSON.writeValueAsString(items);
        } catch (org.springframework.dao.EmptyResultDataAccessException ex) {
            return null;
        } catch (JacksonException ex) {
            throw new IllegalStateException("Could not save the payment billing item snapshot", ex);
        }
    }

    private List<Map<String,Object>> selectPaymentCharges(List<Map<String,Object>> candidates,
            BigDecimal paymentAmount) {
        List<Map<String,Object>> remaining = candidates.stream()
                .filter(item -> ((BigDecimal) item.get("remaining")).signum() > 0)
                .toList();
        if (remaining.isEmpty() || paymentAmount == null || paymentAmount.signum() <= 0) return List.of();
        BigDecimal totalRemaining = remaining.stream()
                .map(item -> (BigDecimal) item.get("remaining"))
                .reduce(BigDecimal.ZERO, (left, right) -> left.add(right));
        BigDecimal target = paymentAmount.min(totalRemaining);
        List<Map<String,Object>> selected;
        if (target.compareTo(totalRemaining) == 0) {
            selected = remaining;
        } else {
            selected = remaining.stream()
                    .filter(item -> ((BigDecimal) item.get("remaining")).compareTo(target) == 0)
                    .findFirst()
                    .map(List::of)
                    .orElseGet(() -> findChargeSubset(remaining, target));
            if (selected.isEmpty()) {
                selected = remaining.stream()
                        .filter(item -> ((BigDecimal) item.get("remaining")).compareTo(target) >= 0)
                        .findFirst()
                        .map(List::of)
                        .orElse(remaining);
            }
        }
        BigDecimal amountLeft = target;
        List<Map<String,Object>> result = new java.util.ArrayList<>();
        for (Map<String,Object> item : selected) {
            BigDecimal remainingAmount = (BigDecimal) item.get("remaining");
            BigDecimal applied = amountLeft.min(remainingAmount);
            if (applied.signum() <= 0) break;
            Map<String,Object> saved = new LinkedHashMap<>(item);
            saved.put("appliedAmount", applied);
            result.add(saved);
            amountLeft = amountLeft.subtract(applied);
        }
        return result;
    }

    private List<Map<String,Object>> findChargeSubset(List<Map<String,Object>> charges,
            BigDecimal target) {
        Map<Long,List<Map<String,Object>>> sums = new LinkedHashMap<>();
        sums.put(0L, List.of());
        long targetCents = target.movePointRight(2).setScale(0, RoundingMode.HALF_UP).longValue();
        for (Map<String,Object> charge : charges) {
            long amountCents = ((BigDecimal) charge.get("remaining"))
                    .movePointRight(2).setScale(0, RoundingMode.HALF_UP).longValue();
            Map<Long,List<Map<String,Object>>> additions = new LinkedHashMap<>();
            for (Map.Entry<Long,List<Map<String,Object>>> entry : sums.entrySet()) {
                long next = entry.getKey() + amountCents;
                if (next > targetCents || sums.containsKey(next)) continue;
                List<Map<String,Object>> subset = new java.util.ArrayList<>(entry.getValue());
                subset.add(charge);
                additions.putIfAbsent(next, subset);
            }
            additions.forEach(sums::putIfAbsent);
            if (sums.containsKey(targetCents)) return sums.get(targetCents);
        }
        return List.of();
    }

    @PutMapping("/leases/{leaseId}/payments/{paymentId}")
    @Transactional
    public Map<String,Object> updateLeasePayment(@PathVariable long leaseId,@PathVariable long paymentId,@Valid @RequestBody PaymentUpdate request) {
        Map<String,Object> payment;
        try { payment=jdbc.queryForMap("""
                SELECT p.invoice_id AS invoiceId,COALESCE(p.lease_id,i.lease_id) AS leaseId,i.amount_due AS amountDue,
                       p.amount,p.payment_method AS method,p.external_reference AS reference,DATE(p.paid_at) AS paymentDate,
                       p.payment_for AS purpose,p.description,p.coverage_month AS coverageMonth,p.notes
                FROM payments p LEFT JOIN invoices i ON i.invoice_id=p.invoice_id
                WHERE p.payment_id=? AND p.status='confirmed'
                FOR UPDATE
                """,paymentId); }
        catch(org.springframework.dao.EmptyResultDataAccessException ex) { throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Confirmed payment was not found"); }
        if(payment.get("leaseId")==null||((Number)payment.get("leaseId")).longValue()!=leaseId)throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Payment was not found for this lease");
        boolean depositCredit = "security_deposit_credit".equals(payment.get("method"));
        Object invoiceValue=payment.get("invoiceId");Long invoiceId=invoiceValue==null?null:((Number)invoiceValue).longValue();
        Long oldInvoiceId = invoiceId;
        if (request.invoiceId() != null) invoiceId = request.invoiceId();
        boolean moved = !Objects.equals(invoiceId, oldInvoiceId);
        String paymentFor=blank(request.paymentFor())?"room_rent":request.paymentFor().toLowerCase();
        if (!Objects.equals(paymentFor, payment.get("purpose"))) {
            ensureDepositUnused(paymentId);
        }
        String lockMessage = "This payment is linked to a used or refunded security deposit and cannot be edited.";
        Boolean locked = jdbc.queryForObject("SELECT " + PAYMENT_EDIT_LOCK
                + " FROM payments p WHERE p.payment_id=?", Boolean.class, paymentId);
        if (Boolean.TRUE.equals(locked)) throw new ResponseStatusException(HttpStatus.CONFLICT, lockMessage);
        if(!List.of("billing","room_rent","wifi","water","electric","security_deposit","other").contains(paymentFor))throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Unsupported payment purpose");
        if("other".equals(paymentFor)&&blank(request.description()))throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Enter a description for other payments");
        String method=request.paymentMethod().strip().toLowerCase(Locale.ROOT);
        if(!List.of("cash","bank_transfer","gcash","maya","cheque","direct_to_owner","other","security_deposit_credit").contains(method))throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Unsupported payment method");
        if (depositCredit && (moved || !"security_deposit_credit".equals(method) || !"billing".equals(paymentFor)))
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "A security deposit credit must stay on its original billing and keep its payment method.");
        if (!depositCredit && "security_deposit_credit".equals(method))
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "Use the security deposit credit option on a billing to apply a deposit.");
        requirePaymentReference(method, request.externalReference());
        String reference = blank(request.externalReference()) ? null : request.externalReference().strip();
        BigDecimal amountDue = (BigDecimal) payment.get("amountDue");
        if (moved) {
            var totals = jdbc.queryForList("""
                    SELECT amount_due FROM invoices WHERE invoice_id=? AND lease_id=?
                      AND is_deleted=FALSE AND status<>'void' FOR UPDATE
                    """, BigDecimal.class, invoiceId, leaseId);
            if (totals.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "Choose an available billing for this lease");
            Boolean destinationLocked = jdbc.queryForObject(
                    "SELECT EXISTS (SELECT 1 FROM payments linked WHERE linked.invoice_id=? AND " + DISPOSED_DEPOSIT + ")",
                    Boolean.class, invoiceId);
            if (Boolean.TRUE.equals(destinationLocked)) throw new ResponseStatusException(HttpStatus.CONFLICT, lockMessage);
            amountDue = totals.get(0);
        }
        BigDecimal otherPaid = invoiceId == null ? BigDecimal.ZERO : nz(jdbc.queryForObject("""
                SELECT SUM(amount) FROM payments
                WHERE invoice_id=? AND status='confirmed' AND payment_id<>?
                """, BigDecimal.class, invoiceId, paymentId));
        if (depositCredit) {
            if (invoiceId == null || request.amount().signum() <= 0 ||
                    request.amount().compareTo(amountDue.subtract(otherPaid)) > 0)
                throw new ResponseStatusException(HttpStatus.CONFLICT,
                        "The deposit credit exceeds the remaining billing balance.");
            jdbc.queryForList("SELECT lease_id FROM leases WHERE lease_id=? FOR UPDATE", Long.class, leaseId);
            BigDecimal originalAmount = (BigDecimal) payment.get("amount");
            BigDecimal available = availableLeaseDepositCredit(leaseId).add(originalAmount);
            BigDecimal rentRemaining = remainingRentForDepositCredit(invoiceId).add(originalAmount);
            if (request.amount().compareTo(available.min(rentRemaining)) > 0)
                throw new ResponseStatusException(HttpStatus.CONFLICT,
                        "The deposit credit exceeds the available deposit or unpaid rent.");
            java.sql.Timestamp updatedPaidAt = java.sql.Timestamp.valueOf(request.paidDate().atStartOfDay());
            // Exclude the original allocation while rebuilding this payment's rent allocation.
            jdbc.update("UPDATE payments SET status='void' WHERE payment_id=?", paymentId);
            String snapshot = billingItemsSnapshot(invoiceId, List.of(), request.amount());
            try {
                List<Map<String,Object>> items = JSON.readValue(snapshot, new TypeReference<>() {});
                BigDecimal allocatedRent = items.stream()
                        .filter(item -> "room_rent".equals(item.get("type")))
                        .map(item -> new BigDecimal(item.get("appliedAmount").toString()))
                        .reduce(BigDecimal.ZERO, (subtotal, addend) -> subtotal.add(addend));
                if (allocatedRent.compareTo(request.amount()) != 0)
                    throw new ResponseStatusException(HttpStatus.CONFLICT,
                            "The billing no longer has enough unpaid rent for this credit.");
            } catch (JacksonException | NumberFormatException ex) {
                throw new IllegalStateException("Could not rebuild security deposit credit allocation", ex);
            }
            freezeLedgerDetails("lt.payment_id", paymentId, null);
            jdbc.update("""
                    UPDATE payments SET amount=?,paid_at=?,external_reference=?,coverage_month=?,notes=?,
                        description=?,bill_items_snapshot=?,status='confirmed'
                    WHERE payment_id=? AND status='void'
                    """, request.amount(), updatedPaidAt, reference,
                    request.coverageMonth()==null ? null : java.sql.Date.valueOf(request.coverageMonth()),
                    request.notes(), request.description(), snapshot, paymentId);
            BigDecimal totalPaid = otherPaid.add(request.amount());
            String creditInvoiceStatus = totalPaid.compareTo(amountDue)>=0 ? "paid" : "partially_paid";
            jdbc.update("UPDATE invoices SET status=? WHERE invoice_id=?", creditInvoiceStatus, invoiceId);
            appendPaymentLedgerEvent(paymentId, paymentId + "|" + ledgerJson(request), "adjustment", originalAmount);
            activityLog.record("payment_updated", "Payment updated", "payment", paymentId,
                    "Updated security deposit credit payment #%d on billing #%d from ?%s to ?%s."
                            .formatted(paymentId, invoiceId, originalAmount.toPlainString(), request.amount().toPlainString()));
            return Map.of("message","Payment updated","invoiceStatus",creditInvoiceStatus);
        }
        if (invoiceId != null && request.amount().compareTo(amountDue.subtract(otherPaid).max(moved ? BigDecimal.ZERO : (BigDecimal) payment.get("amount"))) > 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Payment exceeds the remaining invoice balance");
        }
        java.sql.Timestamp paidAt=java.sql.Timestamp.valueOf(request.paidDate().atStartOfDay());
        freezeLedgerDetails("lt.payment_id", paymentId, null);
        jdbc.update("""
                UPDATE payments SET invoice_id=?,lease_id=?,amount=?,payment_method=?,external_reference=?,paid_at=?,payment_for=?,
                    description=?,bill_items_snapshot=CASE WHEN ? THEN ? WHEN ?='billing' THEN bill_items_snapshot ELSE NULL END,coverage_month=?,notes=?
                WHERE payment_id=? AND status='confirmed'
                """, invoiceId, leaseId, request.amount(), method, reference, paidAt, paymentFor, request.description(), moved,
                moved && "billing".equals(paymentFor) ? billingItemsSnapshot(invoiceId, null, request.amount()) : null, paymentFor,
                request.coverageMonth() == null ? null : java.sql.Date.valueOf(request.coverageMonth()),
                request.notes(), paymentId);
        if (moved && oldInvoiceId != null) {
            jdbc.update("""
                    UPDATE invoices i SET status=CASE
                        WHEN (SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=i.invoice_id AND status='confirmed') >= i.amount_due THEN 'paid'
                        WHEN EXISTS (SELECT 1 FROM payments WHERE invoice_id=i.invoice_id AND status='confirmed') THEN 'partially_paid'
                        ELSE 'unpaid' END WHERE i.invoice_id=? AND i.status<>'void'
                    """, oldInvoiceId);
        }
        String invoiceStatus="unlinked";
        if(invoiceId!=null){
            BigDecimal totalPaid=otherPaid.add(request.amount());
            invoiceStatus=totalPaid.compareTo(amountDue)>=0?"paid":totalPaid.signum()>0?"partially_paid":"unpaid";
            jdbc.update("UPDATE invoices SET status=? WHERE invoice_id=?",invoiceStatus,invoiceId);
        }
        appendPaymentLedgerEvent(paymentId, paymentId + "|" + ledgerJson(request), "adjustment",
                (BigDecimal) payment.get("amount"));
        String fields = changedFields(payment, "invoiceId", invoiceId, "amount", request.amount(), "method", method, "reference", reference,
                "paymentDate", request.paidDate(), "purpose", paymentFor, "description", request.description(),
                "coverageMonth", request.coverageMonth(), "notes", request.notes());
        BigDecimal previousAmount = (BigDecimal) payment.get("amount");
        String amountChange = previousAmount.compareTo(request.amount()) == 0 ? ""
                : " Amount changed from ₱%s to ₱%s.".formatted(previousAmount.toPlainString(), request.amount().toPlainString());
        String billingChange = moved ? " Applied to billing #" + invoiceId
                + (oldInvoiceId == null ? "." : " (previously billing #" + oldInvoiceId + ").") : "";
        activityLog.record("payment_updated", "Payment updated", "payment", paymentId,
                "Saved payment #%d on lease #%d as ₱%s via %s on %s.%s%s%s".formatted(paymentId, leaseId,
                        request.amount().toPlainString(), method.replace('_', ' '), request.paidDate(), fields, amountChange, billingChange));
        return Map.of("message", "Payment updated", "invoiceStatus", invoiceStatus);
    }

    @DeleteMapping("/leases/{leaseId}/payments/{paymentId}")
    @Transactional
    public Map<String,Object> legacyVoidLeasePayment(@PathVariable long leaseId, @PathVariable long paymentId) {
        return voidLeasePayment(leaseId, paymentId);
    }

    @PostMapping("/leases/{leaseId}/payments/{paymentId}/void")
    @Transactional
    public Map<String,Object> voidLeasePayment(@PathVariable long leaseId, @PathVariable long paymentId) {
        Map<String,Object> payment;
        try { payment=jdbc.queryForMap("""
                SELECT p.invoice_id AS invoiceId,COALESCE(p.lease_id,i.lease_id) AS leaseId,
                       p.amount,p.status AS paymentStatus,i.status AS invoiceStatus
                FROM payments p LEFT JOIN invoices i ON i.invoice_id=p.invoice_id
                WHERE p.payment_id=? AND p.status IN ('pending','confirmed') FOR UPDATE
                """,paymentId); }
        catch(org.springframework.dao.EmptyResultDataAccessException ex) { throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Payment eligible for voiding was not found"); }
        if(payment.get("leaseId")==null||((Number)payment.get("leaseId")).longValue()!=leaseId)throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Payment was not found for this lease");
        Boolean locked = jdbc.queryForObject("SELECT " + PAYMENT_EDIT_LOCK
                + " FROM payments p WHERE p.payment_id=?", Boolean.class, paymentId);
        if (Boolean.TRUE.equals(locked)) throw new ResponseStatusException(HttpStatus.CONFLICT,
                "This payment is linked to a used or refunded security deposit and cannot be voided.");
        Object invoiceValue=payment.get("invoiceId");Long invoiceId=invoiceValue==null?null:((Number)invoiceValue).longValue();
        freezeLedgerDetails("lt.payment_id", paymentId, null);
        jdbc.update("UPDATE payments SET status='void' WHERE payment_id=?",paymentId);
        String invoiceStatus=invoiceId==null ? "unlinked" : (String)payment.get("invoiceStatus");
        if(invoiceId!=null && "confirmed".equals(payment.get("paymentStatus")) && !"void".equals(invoiceStatus)){
            BigDecimal paid=nz(jdbc.queryForObject("SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=? AND status='confirmed'",BigDecimal.class,invoiceId));
            BigDecimal amountDue=nz(jdbc.queryForObject("SELECT amount_due FROM invoices WHERE invoice_id=?",BigDecimal.class,invoiceId));
            invoiceStatus=paid.compareTo(amountDue)>=0?"paid":paid.signum()>0?"partially_paid":"unpaid";
            jdbc.update("UPDATE invoices SET status=? WHERE invoice_id=?",invoiceStatus,invoiceId);
        }
        appendPaymentLedgerEvent(paymentId,
                "PAYMENT_VOIDED|" + paymentId + "|" + leaseId + "|" + invoiceId + "|" + payment.get("amount"),
                "payment_reversal", null);
        activityLog.record("payment_voided", "Payment voided", "payment", paymentId,
                "Voided %s payment #%d of ₱%s on lease #%d%s.".formatted(payment.get("paymentStatus"), paymentId,
                        ((BigDecimal) payment.get("amount")).toPlainString(), leaseId,
                        invoiceId == null ? "" : ". Billing #" + invoiceId + " is " + invoiceStatus.replace('_', ' ')));
        return Map.of("message","Payment voided","invoiceStatus",invoiceStatus);
    }

    @PostMapping("/leases/{leaseId}/payments/{paymentId}/restore")
    @Transactional
    public Map<String,Object> restoreLeasePayment(@PathVariable long leaseId, @PathVariable long paymentId) {
        Map<String,Object> payment;
        try { payment = jdbc.queryForMap("""
                SELECT p.invoice_id AS invoiceId,COALESCE(p.lease_id,i.lease_id) AS leaseId,
                       p.amount,p.paid_at AS paidAt,p.payment_method AS method,
                       p.bill_items_snapshot AS billItemsSnapshot
                FROM payments p LEFT JOIN invoices i ON i.invoice_id=p.invoice_id
                WHERE p.payment_id=? AND p.status='void' FOR UPDATE
                """, paymentId); }
        catch (org.springframework.dao.EmptyResultDataAccessException ex) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Voided payment was not found");
        }
        if (payment.get("leaseId") == null || ((Number)payment.get("leaseId")).longValue() != leaseId)
            throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Payment was not found for this lease");
        Boolean locked = jdbc.queryForObject("SELECT " + PAYMENT_EDIT_LOCK
                + " FROM payments p WHERE p.payment_id=?", Boolean.class, paymentId);
        if (Boolean.TRUE.equals(locked)) throw new ResponseStatusException(HttpStatus.CONFLICT,
                "This payment is linked to a used or refunded security deposit and cannot be restored.");
        Long invoiceId = payment.get("invoiceId") == null ? null : ((Number)payment.get("invoiceId")).longValue();
        String invoiceStatus = "unlinked";
        if (invoiceId != null) {
            Map<String,Object> invoice = jdbc.queryForMap("""
                    SELECT i.lease_id AS leaseId,i.amount_due AS amountDue,i.status,i.is_deleted AS isDeleted,
                           COALESCE((SELECT SUM(p.amount) FROM payments p
                               WHERE p.invoice_id=i.invoice_id AND p.status='confirmed'),0) AS paid
                    FROM invoices i WHERE i.invoice_id=? FOR UPDATE
                    """, invoiceId);
            Object deleted = invoice.get("isDeleted");
            if (((Number)invoice.get("leaseId")).longValue()!=leaseId
                    || Boolean.TRUE.equals(deleted) || (deleted instanceof Number n && n.intValue()!=0)
                    || "void".equals(invoice.get("status")))
                throw new ResponseStatusException(HttpStatus.CONFLICT,"The linked billing is no longer active.");
            BigDecimal balance = ((BigDecimal)invoice.get("amountDue")).subtract((BigDecimal)invoice.get("paid"));
            if (payment.get("paidAt") != null && ((BigDecimal)payment.get("amount")).compareTo(balance)>0)
                throw new ResponseStatusException(HttpStatus.CONFLICT,
                        "Restoring this payment would exceed the remaining billing balance.");
            String snapshot = (String) payment.get("billItemsSnapshot");
            if (snapshot != null && !snapshot.isBlank()) {
                List<BillingPaymentAllocation> confirmedAllocations = billingPaymentAllocations(invoiceId, false);
                for (BillingPaymentAllocation allocation : billingPaymentAllocations(invoiceId, false, true)) {
                    if (allocation.paymentId() != paymentId) continue;
                    for (Long chargeId : allocation.chargeAmounts().keySet()) {
                        List<BigDecimal> chargeAmounts = jdbc.queryForList(
                                "SELECT amount FROM invoice_charges WHERE invoice_id=? AND charge_id=?",
                                BigDecimal.class, invoiceId, chargeId);
                        if (chargeAmounts.isEmpty())
                            throw new ResponseStatusException(HttpStatus.CONFLICT,
                                    "A charge linked to this payment was removed from the billing.");
                        BigDecimal alreadyApplied = confirmedAllocations.stream()
                                .map(confirmed -> confirmed.amountFor(chargeId))
                                .reduce(BigDecimal.ZERO, (subtotal, addend) -> subtotal.add(addend));
                        if (alreadyApplied.add(allocation.amountFor(chargeId)).compareTo(chargeAmounts.get(0))>0)
                            throw new ResponseStatusException(HttpStatus.CONFLICT,
                                    "Restoring this payment would exceed a charge on the billing.");
                    }
                }
            }
            if ("security_deposit_credit".equals(payment.get("method")) && payment.get("paidAt") != null) {
                BigDecimal available = availableLeaseDepositCredit(leaseId).min(remainingRentForDepositCredit(invoiceId));
                if (((BigDecimal)payment.get("amount")).compareTo(available)>0)
                    throw new ResponseStatusException(HttpStatus.CONFLICT,
                            "The security deposit credit is no longer available for this billing.");
            }
            BigDecimal newPaid = (BigDecimal) invoice.get("paid");
            if (payment.get("paidAt") != null) newPaid = newPaid.add((BigDecimal)payment.get("amount"));
            invoiceStatus = newPaid.compareTo((BigDecimal)invoice.get("amountDue"))>=0
                    ? "paid" : newPaid.signum()>0 ? "partially_paid" : "unpaid";
        }
        // Pending payments have no paid date; confirmed payments retain their original paid date.
        String restoredStatus = payment.get("paidAt") == null ? "pending" : "confirmed";
        jdbc.update("UPDATE payments SET status=? WHERE payment_id=? AND status='void'", restoredStatus, paymentId);
        if (invoiceId != null && "confirmed".equals(restoredStatus))
            jdbc.update("UPDATE invoices SET status=? WHERE invoice_id=?", invoiceStatus, invoiceId);
        appendPaymentLedgerEvent(paymentId,
                "PAYMENT_RESTORED|" + paymentId + "|" + leaseId + "|" + invoiceId + "|" + payment.get("amount") + "|" + restoredStatus,
                "adjustment", null);
        activityLog.record("payment_restored", "Payment restored", "payment", paymentId,
                "Restored payment #%d of ?%s on lease #%d%s.".formatted(paymentId,
                        ((BigDecimal)payment.get("amount")).toPlainString(), leaseId,
                        invoiceId == null ? "" : ". Billing #" + invoiceId + " is " + invoiceStatus.replace('_',' ')));
        return Map.of("message","Payment restored","paymentStatus",restoredStatus,"invoiceStatus",invoiceStatus);
    }
    @PostMapping("/leases")
    @Transactional
    public Map<String, Object> createLease(@Valid @RequestBody LeaseCreate request) {
        if (request.tenantId() == null || request.roomId() == null || request.startDate() == null || request.monthlyRent() == null)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Tenant, room, start date, and monthly rent are required");
        String status = "active";
        requireTenantWithoutActiveLease(request.tenantId(), null);
        lockRoomWithLeaseSlot(request.roomId(), null);
        BigDecimal rent = request.monthlyRent();
        KeyHolder bookingKey = new GeneratedKeyHolder();
        jdbc.update(connection -> {
            var ps = connection.prepareStatement("INSERT INTO bookings (tenant_id,room_id,requested_move_in,requested_move_out,quoted_monthly_rate,status) VALUES (?,?,?,?,?,'converted')", Statement.RETURN_GENERATED_KEYS);
            ps.setLong(1, request.tenantId()); ps.setLong(2, request.roomId()); ps.setDate(3, java.sql.Date.valueOf(request.startDate()));
            if (request.endDate() == null) ps.setNull(4, Types.DATE); else ps.setDate(4, java.sql.Date.valueOf(request.endDate()));
            ps.setBigDecimal(5, rent); return ps;
        }, bookingKey);
        KeyHolder leaseKey = new GeneratedKeyHolder();
        jdbc.update(connection -> {
            var ps = connection.prepareStatement("""
                    INSERT INTO leases (booking_id,tenant_id,room_id,start_date,end_date,monthly_rent,deposit_amount,advance_last_month_rent,monthly_due_day,lease_status,terms)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?)
                    """, Statement.RETURN_GENERATED_KEYS);
            ps.setLong(1, generatedId(bookingKey)); ps.setLong(2, request.tenantId()); ps.setLong(3, request.roomId());
            ps.setDate(4, java.sql.Date.valueOf(request.startDate()));
            if (request.endDate() == null) ps.setNull(5, Types.DATE); else ps.setDate(5, java.sql.Date.valueOf(request.endDate()));
            ps.setBigDecimal(6, rent); ps.setBigDecimal(7, nz(request.securityDeposit())); ps.setBigDecimal(8, nz(request.advanceLastMonthRent()));
            ps.setInt(9, request.monthlyDueDay() == null ? 1 : request.monthlyDueDay());
            ps.setString(10, status); ps.setString(11, request.terms()); return ps;
        }, leaseKey);
        long leaseId = generatedId(leaseKey);
        activityLog.record("lease_created", "Lease created", "lease", leaseId,
                "Created %s lease #%d for tenant #%d in room #%d starting %s at ₱%s monthly."
                        .formatted(status, leaseId, request.tenantId(), request.roomId(), request.startDate(), rent.toPlainString()));
        jdbc.update("UPDATE rooms SET status='occupied' WHERE room_id=?", request.roomId());
        {
            YearMonth moveInMonth=YearMonth.from(request.startDate());
            BillingCoverage coverage=monthlyBillingCoverage(request.startDate(),request.endDate(),moveInMonth);
            String moveInInvoice="BILL-"+moveInMonth.toString().replace("-","")+"-"+randomHex(3).toUpperCase();
            KeyHolder invoiceKey=new GeneratedKeyHolder();
            jdbc.update(connection->{var ps=connection.prepareStatement("INSERT INTO invoices (lease_id,invoice_number,invoice_type,billing_period_start,billing_period_end,amount_due,due_date,status) VALUES (?,?, 'rent',?,?,?,?, 'unpaid')",Statement.RETURN_GENERATED_KEYS);ps.setLong(1,generatedId(leaseKey));ps.setString(2,moveInInvoice);ps.setDate(3,java.sql.Date.valueOf(coverage.start()));ps.setDate(4,java.sql.Date.valueOf(coverage.end()));ps.setBigDecimal(5,rent.add(nz(request.securityDeposit())));ps.setDate(6,java.sql.Date.valueOf(request.startDate()));return ps;},invoiceKey);
            long invoiceId = generatedId(invoiceKey);
            if(nz(request.securityDeposit()).signum()>0)jdbc.update("INSERT INTO invoice_charges (invoice_id,description,charge_type,amount) VALUES (?,?, 'security_deposit',?)",invoiceId,"Security Deposit",nz(request.securityDeposit()));
            logBillingCreated(invoiceId, moveInInvoice, leaseId, rent.add(nz(request.securityDeposit())));
        }
        return Map.of("leaseId", leaseId);
    }

    private static final String LEDGER_DETAILS = """
                SELECT lt.ledger_transaction_id AS id, lt.transaction_type AS type,
                       lt.payment_id AS paymentId,
                       lt.transaction_hash AS transactionHash, lt.payload_hash AS payloadHash,
                       lt.recorded_at AS recordedAt, lb.block_height AS blockHeight,
                       lb.block_hash AS blockHash, lb.previous_block_hash AS previousBlockHash,
                       CASE
                           WHEN EXISTS (
                               SELECT 1 FROM ledger_transactions later
                               WHERE later.payment_id=lt.payment_id
                                   AND later.ledger_transaction_id>lt.ledger_transaction_id
                                   AND later.transaction_type IN ('payment','adjustment')
                           ) THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(snapshot.details_json,'$.amount')) AS DECIMAL(12,2))
                           ELSE p.amount
                       END AS amount,
                       CAST(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(snapshot.details_json,'$.previousAmount')),'null')
                           AS DECIMAL(12,2)) AS previousAmount,
                       p.payment_method AS paymentMethod,
                       p.payment_for AS paymentFor, p.description,
                       p.bill_items_snapshot AS billItemsSnapshot,
                       p.status AS paymentStatus,
                       p.invoice_id AS invoiceId, i.invoice_number AS invoiceNumber,
                       p.external_reference AS reference, p.notes,
                       COALESCE(p.paid_at,p.created_at) AS paidAt,
                       DATE_FORMAT(p.coverage_month,'%Y-%m') AS coverageMonth,
                       i.billing_period_start AS periodStart,
                       i.billing_period_end AS periodEnd,
                       COALESCE(i.amount_due,0) AS billingTotal,
                       COALESCE((SELECT SUM(confirmed.amount) FROM payments confirmed
                                 WHERE confirmed.invoice_id=i.invoice_id
                                   AND confirmed.status='confirmed'),0) AS billingAmountPaid,
                       GREATEST(COALESCE(i.amount_due,0)-COALESCE((SELECT SUM(confirmed.amount)
                                 FROM payments confirmed WHERE confirmed.invoice_id=i.invoice_id
                                   AND confirmed.status='confirmed'),0),0) AS billingBalance,
                       tp.full_name AS tenantName, tp.phone AS contactPhone,
                       tenantUser.email AS contactEmail,
                       COALESCE(NULLIF(CONCAT_WS(' - ',
                           NULLIF(TRIM(r.building),''),
                           COALESCE(NULLIF(TRIM(r.category),''),NULLIF(TRIM(r.floor),'')),
                           CONCAT('Room ',r.room_code,CASE WHEN NULLIF(TRIM(r.room_number),'') IS NULL
                               THEN '' ELSE CONCAT('-',TRIM(r.room_number)) END)),''),
                           NULLIF(TRIM(r.name),''),r.room_code) AS roomName,
                       CASE p.recorded_by
                           WHEN 'admin' THEN 'Admin'
                           WHEN 'staff_recorded' THEN 'Staff-recorded'
                           ELSE COALESCE(u.username,'—')
                       END AS recordedBy
                FROM ledger_transactions lt
                JOIN ledger_blocks lb ON lb.block_id=lt.block_id
                LEFT JOIN audit_logs snapshot ON snapshot.entity_type='ledger_transaction'
                    AND snapshot.entity_id=lt.ledger_transaction_id AND snapshot.action='payment_amount_recorded'
                LEFT JOIN payments p ON p.payment_id=lt.payment_id
                LEFT JOIN invoices i ON i.invoice_id=p.invoice_id
                LEFT JOIN leases l ON l.lease_id=COALESCE(p.lease_id,i.lease_id)
                LEFT JOIN tenant_profiles tp ON tp.tenant_id=COALESCE(p.tenant_id,l.tenant_id)
                LEFT JOIN users tenantUser ON tenantUser.user_id=tp.user_id
                LEFT JOIN rooms r ON r.room_id=l.room_id
                LEFT JOIN users u ON u.user_id=lt.recorded_by_user_id
                """;

    private String ledgerJson(Object value) {
        try {
            return webJson.writeValueAsString(value);
        } catch (JacksonException ex) {
            throw new IllegalStateException("Unable to serialize ledger details", ex);
        }
    }

    private static final String LEDGER_SNAPSHOT_JOIN = """
            LEFT JOIN audit_logs frozen ON frozen.entity_type='ledger_transaction'
                AND frozen.entity_id=lt.ledger_transaction_id AND frozen.action='payment_details_recorded'
            """;

    private void freezeLedgerDetails(String idColumn, long id, BigDecimal previousAmount) {
        var rows = jdbc.queryForList(LEDGER_DETAILS + LEDGER_SNAPSHOT_JOIN
                + "WHERE " + idColumn + "=? AND frozen.entity_id IS NULL", id);
        for (var row : rows) {
            if (previousAmount != null) row.put("previousAmount", previousAmount);
            jdbc.update("""
                    INSERT INTO audit_logs (action,entity_type,entity_id,details_json)
                    VALUES ('payment_details_recorded','ledger_transaction',?,?)
                    """, row.get("id"), ledgerJson(row));
        }
    }

    @GetMapping("/ledger/transactions")
    public List<Map<String, Object>> transactions(
            @RequestParam(name="transactionHash", required=false) String transactionHash) {
        String sql = "SELECT live.*, frozen.details_json AS frozenDetails FROM ("
                + LEDGER_DETAILS + ") live LEFT JOIN audit_logs frozen ON frozen.entity_type='ledger_transaction' "
                + "AND frozen.entity_id=live.id AND frozen.action='payment_details_recorded' ";
        var rows = blank(transactionHash)
                ? jdbc.queryForList(sql + "ORDER BY live.recordedAt DESC, live.id DESC LIMIT 100")
                : jdbc.queryForList(sql + "WHERE live.transactionHash=?", transactionHash.strip().toLowerCase(Locale.ROOT));
        for (var row : rows) {
            Object snapshot = row.remove("frozenDetails");
            if (snapshot != null) {
                try {
                    row.putAll(webJson.readValue(snapshot.toString(), new TypeReference<Map<String,Object>>() {}));
                } catch (JacksonException ex) {
                    throw new IllegalStateException("Unable to read ledger details", ex);
                }
            }
            if (row.remove("verifiedAmount") instanceof Number amount) {
                row.put("amount", amount);
                row.put("previousAmount", row.get("verifiedPreviousAmount"));
            }
            row.remove("verifiedPreviousAmount");
        }
        return rows;
    }

    @GetMapping("/ledger/blocks")
    public List<Map<String, Object>> blocks() {
        return jdbc.queryForList("""
                SELECT b.block_id AS id,b.block_height AS blockHeight,b.previous_block_hash AS previousBlockHash,
                       b.merkle_root AS merkleRoot,b.block_hash AS blockHash,b.created_at AS createdAt,
                       (SELECT COUNT(*) FROM ledger_transactions t WHERE t.block_id=b.block_id) AS transactionCount
                FROM ledger_blocks b ORDER BY b.block_height DESC LIMIT 100
                """);
    }

    @GetMapping("/lookups/tenants")
    public List<Map<String, Object>> tenantOptions() {
        return jdbc.queryForList("""
                SELECT tp.tenant_id AS id,tp.full_name AS name FROM tenant_profiles tp
                WHERE tp.tenant_status='active' AND tp.is_deleted=FALSE
                  AND NOT EXISTS (
                      SELECT 1 FROM leases l WHERE l.tenant_id=tp.tenant_id
                        AND l.lease_status='active' AND l.is_deleted=FALSE
                  )
                ORDER BY tp.full_name,tp.tenant_id
                """);
    }

    private void requireTenantWithoutActiveLease(long tenantId, Long currentLeaseId) {
        if (jdbc.queryForList("""
                SELECT tenant_id FROM tenant_profiles
                WHERE tenant_id=? AND tenant_status='active' AND is_deleted=FALSE FOR UPDATE
                """, Long.class, tenantId).isEmpty()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose an active tenant");
        }
        if (!jdbc.queryForList("""
                SELECT lease_id FROM leases WHERE tenant_id=? AND lease_status='active' AND is_deleted=FALSE
                  AND (? IS NULL OR lease_id<>?) LIMIT 1 FOR UPDATE
                """, Long.class, tenantId, currentLeaseId, currentLeaseId).isEmpty()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This tenant already has an active lease");
        }
    }

    private Map<String, Object> lockRoomWithLeaseSlot(long roomId, Long currentLeaseId) {
        Map<String, Object> room = jdbc.queryForList("""
                SELECT COALESCE(r.monthly_rate,rt.base_monthly_rate) AS rate,
                       COALESCE(r.capacity,rt.capacity) AS capacity,LOWER(TRIM(r.status)) AS status
                FROM rooms r JOIN room_types rt ON rt.room_type_id=r.room_type_id
                WHERE r.room_id=? FOR UPDATE OF r
                """, roomId).stream().findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Room was not found"));
        int occupants = jdbc.queryForList("""
                SELECT lease_id FROM leases
                WHERE room_id=? AND lease_status='active' AND is_deleted=FALSE
                  AND (? IS NULL OR lease_id<>?) FOR UPDATE
                """, Long.class, roomId, currentLeaseId, currentLeaseId).size();
        if (occupants >= ((Number) room.get("capacity")).intValue()
                || (currentLeaseId == null && !List.of("available", "occupied").contains(room.get("status")))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This room has no available slots");
        }
        return room;
    }

    private void requireLeaseAmountsWithinRoomRate(long roomId, BigDecimal rent, BigDecimal deposit) {
        Map<String,Object> room = jdbc.queryForList("""
                SELECT COALESCE(r.monthly_rate,rt.base_monthly_rate) AS rate,
                       COALESCE(r.capacity,rt.capacity) AS capacity
                FROM rooms r JOIN room_types rt ON rt.room_type_id=r.room_type_id
                WHERE r.room_id=?
                """, roomId).stream().findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Room was not found"));
        BigDecimal maximumRent = ((BigDecimal) room.get("rate"))
                .divide(BigDecimal.valueOf(((Number) room.get("capacity")).longValue()), 2, RoundingMode.HALF_UP);
        if (rent.compareTo(maximumRent) > 0)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "Tenant monthly rent cannot exceed the selected room's per-tenant monthly rate of ?" + maximumRent);
        if (deposit.compareTo(rent) > 0)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "Security deposit cannot exceed one month of tenant rent.");
    }

    @GetMapping("/lookups/rooms")
    public List<Map<String, Object>> roomOptions() {
        return jdbc.queryForList("""
                SELECT r.room_id AS id,NULLIF(TRIM(r.name),'') AS name,
                       r.room_code AS roomCode,r.room_number AS roomNumber,r.building,r.category,r.floor,
                       COALESCE(r.monthly_rate,rt.base_monthly_rate) AS monthlyRate,
                       COALESCE(r.capacity,rt.capacity) AS capacity,LOWER(TRIM(r.status)) AS status,
                       COALESCE(active.occupants,0) AS occupants,
                       GREATEST(COALESCE(r.capacity,rt.capacity)-COALESCE(active.occupants,0),0) AS availableSlots
                FROM rooms r JOIN room_types rt ON rt.room_type_id=r.room_type_id
                LEFT JOIN (SELECT room_id,COUNT(*) AS occupants FROM leases WHERE lease_status='active' AND is_deleted=FALSE GROUP BY room_id) active
                       ON active.room_id=r.room_id
                WHERE LOWER(TRIM(r.status)) IN ('available','reserved','occupied','maintenance')
                ORDER BY r.room_code
                """);
    }

    private long one(@NonNull String sql) { return requireNonNull(jdbc.queryForObject(sql, Long.class), "Count query returned null"); }
    private BigDecimal nz(@Nullable BigDecimal value) { return value==null?BigDecimal.ZERO:value; }
    private long generatedId(KeyHolder keyHolder) {
        Number key = keyHolder.getKey();
        if (key == null) throw new IllegalStateException("Database did not return a generated key");
        return key.longValue();
    }
    private BigDecimal sumBillingCharges(List<BillingCharge> charges) {
        BigDecimal total = BigDecimal.ZERO;
        for (BillingCharge charge : charges) {
            if (charge != null) total = total.add(nz(charge.amount()));
        }
        return total;
    }
    private String billingChargeDescription(String type,String description) {
        if(!blank(description)) return description.trim();
        if("other".equals(type))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Enter a description for an Other charge");
        return switch(type) {
            case "wifi" -> "WiFi";
            case "water" -> "Water";
            case "electric" -> "Electricity";
            case "security_deposit" -> "Security Deposit";
            default -> "Charge";
        };
    }
    private BigDecimal sumChargeRows(List<Map<String,Object>> charges) {
        BigDecimal total = BigDecimal.ZERO;
        for (Map<String,Object> charge : charges) {
            if (charge != null) total = total.add(nz((BigDecimal) charge.get("amount")));
        }
        return total;
    }
    private record BillingPaymentAllocation(long paymentId, Map<Long,BigDecimal> chargeAmounts, boolean unallocated) {
        BigDecimal amountFor(long chargeId) {
            return chargeAmounts.getOrDefault(chargeId, BigDecimal.ZERO);
        }

        boolean appliesTo(long chargeId) {
            return unallocated || amountFor(chargeId).signum() > 0;
        }
    }

    private List<BillingPaymentAllocation> billingPaymentAllocations(long invoiceId, boolean lock) {
        return billingPaymentAllocations(invoiceId, lock, false);
    }

    private List<BillingPaymentAllocation> billingPaymentAllocations(long invoiceId, boolean lock, boolean includeHistory) {
        String sql = "SELECT payment_id,bill_items_snapshot FROM payments WHERE invoice_id=?"
                + (includeHistory ? "" : " AND status='confirmed'");
        return jdbc.query(lock ? sql + " FOR UPDATE" : sql, (row, index) -> {
            long paymentId = row.getLong("payment_id");
            String snapshot = row.getString("bill_items_snapshot");
            if (blank(snapshot)) return new BillingPaymentAllocation(paymentId, Map.of(), true);
            try {
                List<Map<String,Object>> items = JSON.readValue(snapshot, new TypeReference<>() {});
                if (items == null) return new BillingPaymentAllocation(paymentId, Map.of(), true);
                Map<Long,BigDecimal> amounts = new java.util.HashMap<>();
                for (Map<String,Object> item : items) {
                    if (item == null || !(item.get("chargeId") instanceof Number chargeId)) continue;
                    Object amount = item.get("appliedAmount");
                    if (amount == null) amount = item.get("amount");
                    if (amount != null) amounts.merge(chargeId.longValue(), new BigDecimal(amount.toString()), (left, right) -> left.add(right));
                }
                return new BillingPaymentAllocation(paymentId, amounts, false);
            } catch (JacksonException | NumberFormatException ex) {
                throw new IllegalStateException("Could not read recorded billing item payments", ex);
            }
        }, invoiceId);
    }

    private void requireUnusedBillingDeposit(long invoiceId) {
        if (!jdbc.queryForList("SELECT linked.payment_id FROM payments linked WHERE linked.invoice_id=? AND "
                + DISPOSED_DEPOSIT + " FOR UPDATE", Long.class, invoiceId).isEmpty()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "A used or refunded security deposit cannot be removed or reduced.");
        }
    }

    private boolean voidPaymentsForRemovedCharges(long invoiceId, List<Long> removedIds, List<Long> removedDepositIds) {
        boolean voided = false;
        for (BillingPaymentAllocation allocation : billingPaymentAllocations(invoiceId, true)) {
            Long chargeId = removedIds.stream().filter(id -> allocation.appliesTo(id)).findFirst().orElse(null);
            if (chargeId == null) continue;
            long paymentId = allocation.paymentId();
            if (removedIds.stream().anyMatch(id -> !removedDepositIds.contains(id) && allocation.appliesTo(id))) {
                ensureDepositUnused(paymentId);
            }
            if (jdbc.update("UPDATE payments SET status='void' WHERE payment_id=? AND status='confirmed'", paymentId) == 0) continue;
            appendPaymentLedgerEvent(paymentId,
                    "PAYMENT_VOIDED_WITH_CHARGE_DELETION|" + paymentId + "|" + invoiceId + "|" + chargeId,
                    "payment_reversal", null);
            activityLog.record("payment_voided", "Payment voided", "payment", paymentId,
                    "Voided payment #%d because charge #%d was removed from billing #%d."
                            .formatted(paymentId, chargeId, invoiceId));
            voided = true;
        }
        return voided;
    }

    private void addChargePaymentInfo(long invoiceId, List<Map<String,Object>> charges) {
        if (charges.isEmpty()) return;
        List<BillingPaymentAllocation> allocations = billingPaymentAllocations(invoiceId, false);
        List<Long> creditPaymentIds = jdbc.queryForList("""
                SELECT p.payment_id FROM payments p JOIN invoices i ON i.lease_id=p.lease_id
                WHERE i.invoice_id=? AND p.status='confirmed'
                  AND p.payment_method='security_deposit_credit'
                """, Long.class, invoiceId);
        for (Map<String,Object> charge : charges) {
            long chargeId = ((Number) charge.get("id")).longValue();
            BigDecimal paid = allocations.stream().map(allocation -> allocation.amountFor(chargeId))
                    .reduce(BigDecimal.ZERO, (left, right) -> left.add(right));
            List<Long> linkedPaymentIds = allocations.stream().filter(allocation -> allocation.appliesTo(chargeId))
                    .map(allocation -> allocation.paymentId()).toList();
            charge.put("paidAmount", paid);
            boolean creditLocked = "security_deposit".equals(charge.get("type")) && !creditPaymentIds.isEmpty();
            charge.put("linkedPaymentIds", linkedPaymentIds);
            charge.put("creditLocked", creditLocked);
            charge.put("lockedForPayment", !linkedPaymentIds.isEmpty() || creditLocked);
        }
    }
    private boolean blank(String value) { return value==null || value.isBlank(); }
    private static String sha256(String value) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8))); }
        catch (java.security.NoSuchAlgorithmException ex) { throw new IllegalStateException("SHA-256 is unavailable",ex); }
    }
    private String nullIfBlank(String value) { return blank(value) ? null : value.trim(); }
    private String randomHex(int bytes) { byte[] random=new byte[bytes]; secureRandom.nextBytes(random); return HexFormat.of().formatHex(random); }
    private Path safeUploadPath(String storedPath, String category, long ownerId) {
        try { return UploadValidation.resolveConfined(uploadDir, storedPath, category, ownerId); }
        catch (java.io.IOException | RuntimeException ex) { return null; }
    }
    private String usernameFor(String fullName) {
        String[] parts = fullName.trim().toLowerCase().split("\\s+");
        String first = parts[0].replaceAll("[^a-z0-9]", "");
        String last = parts.length > 1 ? parts[parts.length - 1].replaceAll("[^a-z0-9]", "") : "tenant";
        if (first.isBlank()) first = "tenant";
        if (last.isBlank()) last = "user";
        String base = first + "." + last;
        String candidate = base;
        int suffix = 2;
        while (Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM users WHERE username=?)", Boolean.class, candidate))) {
            String ending = Integer.toString(suffix++);
            candidate = base.substring(0, Math.min(base.length(), 100 - ending.length())) + ending;
        }
        return candidate;
    }
}
