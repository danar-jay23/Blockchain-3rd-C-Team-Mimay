package com.jollibhauz.api.admin;

import static java.util.Objects.requireNonNull;

import com.jollibhauz.api.config.SessionAuthenticationFilter;
import jakarta.servlet.http.HttpServletRequest;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

@Service
public class AdminActivityLog {
    // Match paymentNumber in the Payments screen, including IDs longer than five digits.
    static final String PAYMENT_NUMBER = """
            CONCAT('PAY-',COALESCE(DATE_FORMAT(p.paid_at,'%Y%m'),'000000'),'-',
                   LPAD(p.payment_id,GREATEST(5,CHAR_LENGTH(p.payment_id)),'0'))
            """.strip();
    private static final String LEASE_NUMBER = """
            CONCAT(DATE_FORMAT(l.start_date,'%Y%m'),'-',
                   LPAD(l.lease_id,GREATEST(5,CHAR_LENGTH(l.lease_id)),'0'))
            """.strip();
    private static final String LEASE_ROOM_NAME = """
            COALESCE(NULLIF(TRIM(lr.name),''),
                CONCAT_WS(' - ',NULLIF(TRIM(lr.building),''),
                    COALESCE(NULLIF(TRIM(lr.category),''),NULLIF(TRIM(lr.floor),'')),
                    CONCAT('Room ',lr.room_code,
                        CASE WHEN NULLIF(TRIM(lr.room_number),'') IS NULL THEN ''
                             ELSE CONCAT('-',TRIM(lr.room_number)) END)))
            """.strip();
    private static final String SAVED_ROOM_NAME = """
            CASE WHEN JSON_TYPE(a.details_json->'$.roomName')='STRING'
                 THEN a.details_json->>'$.roomName' END
            """.strip();
    private static final String RESOLVED_ROOM_NAME = """
            (SELECT COALESCE(NULLIF(TRIM(r.name),''),
                       CONCAT_WS(' - ',NULLIF(TRIM(r.building),''),
                           COALESCE(NULLIF(TRIM(r.category),''),NULLIF(TRIM(r.floor),'')),
                           CONCAT('Room ',CONCAT_WS('-',r.room_code,NULLIF(TRIM(r.room_number),'')))))
             FROM rooms r WHERE a.entity_type='room' AND r.room_id=a.entity_id)
            """;
    private static final String ENTRY_ROOM_NAME = """
            CASE WHEN a.entity_type='room' THEN
                CASE WHEN JSON_CONTAINS_PATH(a.details_json,'one','$.roomName') THEN %s ELSE %s END
            END
            """.formatted(SAVED_ROOM_NAME, RESOLVED_ROOM_NAME);
    private static final String RECORDED_ENTRIES = """
            SELECT a.audit_log_id AS id,a.action AS eventCode,a.entity_type AS entityType,a.entity_id AS entityId,
                   JSON_VALUE(a.details_json,'$.tenantName') AS savedTenant,
                   JSON_VALUE(a.details_json,'$.paymentNumber') AS savedPayment,
                   JSON_VALUE(a.details_json,'$.leaseNumber') AS savedLease,
                   JSON_VALUE(a.details_json,'$.leaseRoomName') AS savedLeaseRoom,
                   JSON_VALUE(a.details_json,'$.occupiedRoomName') AS occupiedRoomName,
                   JSON_VALUE(a.details_json,'$.requestedRoomName') AS requestedRoomName,
                   COALESCE(JSON_VALUE(a.details_json,'$.role'),
                       CASE WHEN a.action='admin_staff_workspace' THEN 'staff' ELSE r.name END) AS actorRole,
                   COALESCE(NULLIF(JSON_VALUE(a.details_json,'$.account'),''),u.username,'Unknown account') AS account,
                   COALESCE(NULLIF(JSON_VALUE(a.details_json,'$.email'),''),u.email) AS email,
                   COALESCE(NULLIF(JSON_VALUE(a.details_json,'$.actionLabel'),''),
                       CASE WHEN a.action='security_deposit_status' THEN 'Security deposit updated'
                            ELSE REPLACE(SUBSTRING(a.action,7),'_',' ') END) AS action,
                   COALESCE(CASE WHEN JSON_TYPE(a.details_json->'$.summary')='STRING'
                                 THEN NULLIF(a.details_json->>'$.summary','') END,
                       CASE WHEN a.action='security_deposit_status' THEN
                           CONCAT('Updated the security deposit on payment #',a.entity_id,
                               COALESCE(CONCAT(' from ',JSON_VALUE(a.details_json,'$.previousStatus')),''),
                               COALESCE(CONCAT(' to ',JSON_VALUE(a.details_json,'$.status')),''),
                               COALESCE(CONCAT(' (₱',COALESCE(JSON_VALUE(a.details_json,'$.statusAmount'),
                                   JSON_VALUE(a.details_json,'$.amount')),')'),''),'.')
                       END) COLLATE utf8mb4_bin AS details,
                   a.ip_address AS ipAddress,UNIX_TIMESTAMP(a.created_at) AS recordedAt,
                   %s AS roomName
            FROM audit_logs a LEFT JOIN users u ON u.user_id=a.user_id
            LEFT JOIN roles r ON r.role_id=u.role_id
            WHERE (LEFT(a.action,6)='admin_' OR a.action='security_deposit_status')
              AND a.action NOT IN ('admin_staff_workspace','admin_message_viewed','admin_tenant_document_opened')
              AND a.action NOT LIKE 'admin_%%_viewed'
              AND a.action NOT LIKE 'admin_%%_edit_opened'
              AND a.action NOT LIKE 'admin_%%_view_opened'
            """.formatted(ENTRY_ROOM_NAME);

    // Legacy record-specific reads identify the data accessed, without establishing user intent.
    // Describe that request before filtering so search uses the same text as both log views.
    private static final String DESCRIBED_ENTRIES = """
            SELECT id,eventCode,entityType,entityId,savedTenant,savedPayment,savedLease,savedLeaseRoom,
                   occupiedRoomName,requestedRoomName,
                   account,actorRole,email,ipAddress,recordedAt,roomName,
                   CASE WHEN eventCode='admin_staff_workspace' THEN
                       CASE requestPattern
                           WHEN 'GET payments/#' THEN 'Payment details accessed'
                           WHEN 'GET billings/#' THEN 'Billing details accessed'
                           WHEN 'GET tenants/#' THEN 'Tenant details accessed'
                           WHEN 'GET rooms/#' THEN 'Room details accessed'
                           WHEN 'GET leases/#' THEN 'Lease details accessed'
                           WHEN 'GET tenants/#/documents/#' THEN 'Tenant document accessed'
                           WHEN 'GET leases/#/billings/#' THEN 'Billing details accessed'
                           WHEN 'PUT tenants/#/application-viewed' THEN 'Tenant application acknowledged'
                           WHEN 'PUT leases/#/viewed' THEN 'Lease notice acknowledged'
                           WHEN 'PUT messages/#/viewed' THEN 'Message acknowledged'
                           WHEN 'POST billings/#/promissory-notes' THEN 'Promissory note submitted'
                           WHEN 'DELETE billings/#/promissory-notes/#' THEN 'Promissory note removal requested'
                           WHEN 'DELETE rooms/#' THEN 'Room removal requested'
                           WHEN 'DELETE leases/#' THEN 'Lease removal requested'
                           WHEN 'DELETE billings/#' THEN 'Billing removal requested'
                           WHEN 'DELETE leases/#/billings/#' THEN 'Billing removal requested'
                           ELSE COALESCE(NULLIF(details,''),'Unspecified request') END
                       ELSE action END AS action,
                   CASE WHEN eventCode='admin_staff_workspace' THEN
                       CASE requestPattern
                           WHEN 'GET payments/#' THEN CONCAT('Accessed details for payment #',%1$s,'.')
                           WHEN 'GET billings/#' THEN CONCAT('Accessed details for billing #',%1$s,'.')
                           WHEN 'GET tenants/#' THEN CONCAT('Accessed details for tenant #',%1$s,'.')
                           WHEN 'GET rooms/#' THEN CONCAT('Accessed details for room #',%1$s,'.')
                           WHEN 'GET leases/#' THEN CONCAT('Accessed details for lease #',%1$s,'.')
                           WHEN 'GET tenants/#/documents/#' THEN CONCAT('Accessed document #',%2$s,' for tenant #',%1$s,'.')
                           WHEN 'GET leases/#/billings/#' THEN CONCAT('Accessed billing #',%2$s,' for lease #',%1$s,'.')
                           WHEN 'PUT tenants/#/application-viewed' THEN CONCAT('Acknowledged the application for tenant #',%1$s,'.')
                           WHEN 'PUT leases/#/viewed' THEN CONCAT('Acknowledged the notice for lease #',%1$s,'.')
                           WHEN 'PUT messages/#/viewed' THEN CONCAT('Acknowledged message #',%1$s,'.')
                           WHEN 'POST billings/#/promissory-notes' THEN CONCAT('Submitted a promissory note request for billing #',%1$s,'.')
                           WHEN 'DELETE billings/#/promissory-notes/#' THEN CONCAT('Requested removal of promissory note #',%2$s,' from billing #',%1$s,'.')
                           WHEN 'DELETE rooms/#' THEN CONCAT('Requested removal of room #',%1$s,'.')
                           WHEN 'DELETE leases/#' THEN CONCAT('Requested removal of lease #',%1$s,'.')
                           WHEN 'DELETE billings/#' THEN CONCAT('Requested removal of billing #',%1$s,'.')
                           WHEN 'DELETE leases/#/billings/#' THEN CONCAT('Requested removal of billing #',%2$s,' from lease #',%1$s,'.')
                           ELSE details END
                       ELSE details END AS details
            FROM (SELECT recorded.*,CASE WHEN eventCode='admin_staff_workspace'
                      THEN REGEXP_REPLACE(details,'[0-9]+','#') END AS requestPattern
                  FROM (%3$s) recorded) requests
            """.formatted("REGEXP_SUBSTR(details,'[0-9]+',1,1)", "REGEXP_SUBSTR(details,'[0-9]+',1,2)", RECORDED_ENTRIES);

    // Older summaries identify records by database key. Resolve only references from the
    // application's own sentence templates, leaving names, notes and document titles intact.
    private static final String ENTRIES = """
            WITH described AS (%s), refs AS (
                SELECT d.*,
                    CASE WHEN entityType IN ('tenant','tenant_document','lease') OR eventCode='admin_staff_workspace'
                         THEN REGEXP_SUBSTR(details,'tenant #[0-9]+(?=[.]$| in room #)') END AS tenantRef,
                    CASE WHEN entityType IN ('invoice','payment') OR eventCode='admin_staff_workspace'
                         THEN REGEXP_SUBSTR(details,'(billing|invoice) #[0-9]+',1,1,'i') END AS billRef,
                    CASE WHEN eventCode='admin_payment_updated'
                         THEN REGEXP_SUBSTR(details,'previously billing #[0-9]+') END AS priorBillRef,
                    CASE WHEN entityType='payment' OR eventCode='admin_staff_workspace'
                         THEN REGEXP_SUBSTR(details,'payment #[0-9]+') END AS payRef
                FROM described d
            ), targets AS (
                SELECT e.*,COALESCE(savedTenant,t.full_name,pt.full_name) AS tenantName,
                       COALESCE(savedTenant,entityTenant.full_name,t.full_name,pt.full_name) AS targetTenantName,
                       COALESCE(i.invoice_number,CONCAT('ID ',SUBSTRING_INDEX(billRef,'#',-1))) AS billNumber,
                       COALESCE(savedPayment,
                           CASE WHEN eventCode IN ('admin_payment_recorded','admin_payment_updated')
                                THEN CONCAT('PAY-',REPLACE(SUBSTR(REGEXP_SUBSTR(details,' on [0-9]{4}-[0-9]{2}-[0-9]{2}'),5,7),'-',''),
                                    '-',LPAD(SUBSTRING_INDEX(payRef,'#',-1),GREATEST(5,CHAR_LENGTH(SUBSTRING_INDEX(payRef,'#',-1))),'0')) END,
                           %s,CONCAT('ID ',SUBSTRING_INDEX(payRef,'#',-1))) AS payNumber,
                       CASE WHEN priorBillRef IS NULL THEN details ELSE
                           INSERT(details,LOCATE(priorBillRef,details),CHAR_LENGTH(priorBillRef),
                               CONCAT('previously billing ',COALESCE(prior.invoice_number,CONCAT('ID ',SUBSTRING_INDEX(priorBillRef,'#',-1)))))
                       END AS withPrior
                FROM refs e
                LEFT JOIN tenant_profiles t ON t.tenant_id=CAST(SUBSTRING_INDEX(tenantRef,'#',-1) AS UNSIGNED)
                LEFT JOIN tenant_profiles entityTenant ON entityType='tenant' AND entityTenant.tenant_id=entityId
                LEFT JOIN invoices i ON i.invoice_id=CAST(SUBSTRING_INDEX(billRef,'#',-1) AS UNSIGNED)
                LEFT JOIN invoices prior ON prior.invoice_id=CAST(SUBSTRING_INDEX(priorBillRef,'#',-1) AS UNSIGNED)
                LEFT JOIN payments p ON p.payment_id=CAST(SUBSTRING_INDEX(payRef,'#',-1) AS UNSIGNED)
                LEFT JOIN tenant_profiles pt ON pt.tenant_id=p.tenant_id
            ), billings AS (
                SELECT targets.*,
                    CASE WHEN eventCode='admin_billing_created' THEN
                             REGEXP_REPLACE(details,'^Created billing #[0-9]+ [(](.+?)[)] for lease','Created billing $1 for lease')
                         WHEN eventCode='admin_payment_recorded' AND billRef IS NOT NULL AND tenantName IS NOT NULL THEN
                             REPLACE(REPLACE(withPrior,CONCAT('for ',billRef),
                                 CONCAT('for ',tenantName,'''s billing')),' (billing).','.')
                         WHEN billRef IS NOT NULL THEN INSERT(withPrior,LOCATE(billRef,withPrior),CHAR_LENGTH(billRef),
                             CONCAT(SUBSTRING_INDEX(billRef,' #',1),' ',billNumber))
                         ELSE withPrior END AS withBill
                FROM targets
            ), rendered AS (
            SELECT id,eventCode,entityType,entityId,COALESCE(tenantName,targetTenantName) AS tenantName,targetTenantName,
                savedLease,savedLeaseRoom,occupiedRoomName,requestedRoomName,
                account,actorRole,email,action,ipAddress,recordedAt,roomName,
                CASE WHEN eventCode='admin_tenant_created' THEN
                         REGEXP_REPLACE(details,'^Created tenant #[0-9]+ [(](.*)[)] with ','Created tenant $1 with ')
                     WHEN eventCode='admin_tenant_updated' THEN
                         REGEXP_REPLACE(details,'^Tenant #[0-9]+ [(](.*?)[)][.] ','Tenant $1. ')
                     WHEN eventCode='admin_tenant_deleted' THEN
                         REGEXP_REPLACE(details,'^Marked tenant #[0-9]+ [(](.*)[)] as deleted','Marked tenant $1 as deleted')
                     WHEN tenantRef IS NOT NULL THEN
                         INSERT(details,REGEXP_INSTR(details,'tenant #[0-9]+(?=[.]$| in room #)'),CHAR_LENGTH(tenantRef),
                             CONCAT('tenant ',COALESCE(tenantName,'(name unavailable)')))
                     WHEN payRef IS NOT NULL THEN
                         INSERT(withBill,LOCATE(payRef,withBill),CHAR_LENGTH(payRef),CONCAT('payment ',payNumber))
                     ELSE withBill END COLLATE utf8mb4_bin AS details
            FROM billings
            ), leaseReferences AS (
                SELECT rendered.*,
                    REGEXP_SUBSTR(details,'lease #[0-9]+') AS leaseRef,
                    REGEXP_SUBSTR(details,'room #[0-9]+') AS roomRef
                FROM rendered
            ), leaseNames AS (
                SELECT refs.*,
                    COALESCE(savedLease,%s) AS leaseNumber,
                    COALESCE(NULLIF(savedLeaseRoom,''),NULLIF(%s,'')) AS leaseRoomName,
                    COALESCE(targetTenantName,lt.full_name) AS entryTenantName
                FROM leaseReferences refs
                LEFT JOIN leases l ON l.lease_id=CASE WHEN entityType='lease' THEN entityId
                    ELSE CAST(SUBSTRING_INDEX(leaseRef,'#',-1) AS UNSIGNED) END
                LEFT JOIN tenant_profiles lt ON lt.tenant_id=l.tenant_id
                LEFT JOIN rooms lr ON lr.room_id=CASE WHEN entityType='lease'
                    THEN l.room_id ELSE CAST(SUBSTRING_INDEX(roomRef,'#',-1) AS UNSIGNED) END
            ), namedLeases AS (
                SELECT leaseNames.*,
                    CASE WHEN leaseRef IS NOT NULL AND leaseNumber IS NOT NULL THEN
                        INSERT(details,LOCATE(leaseRef,details),CHAR_LENGTH(leaseRef),CONCAT('lease ',leaseNumber))
                         ELSE details END AS withLease
                FROM leaseNames
            )
            SELECT id,account,actorRole,email,action,ipAddress,recordedAt,roomName,
                entryTenantName AS tenantName,
                CASE WHEN entityType='lease' OR
                           (eventCode='admin_tenant_updated' AND
                            REGEXP_LIKE(details,'^Moved the tenant to Inactive after removal from room #[0-9]+[.]$'))
                     THEN leaseRoomName ELSE occupiedRoomName END AS relatedRoomName,
                requestedRoomName,
                CASE WHEN eventCode='admin_tenant_updated'
                          AND REGEXP_LIKE(details,'^Moved the tenant to Inactive after removal from room #[0-9]+[.]$')
                     THEN CONCAT('Removed ',COALESCE(tenantName,'tenant (name unavailable)'),' from ',
                          COALESCE(leaseRoomName,roomRef),' and moved the tenant to Inactive.')
                     WHEN roomRef IS NOT NULL AND leaseRoomName IS NOT NULL
                          AND eventCode LIKE 'admin_lease_%%' THEN
                    INSERT(withLease,LOCATE(roomRef,withLease),CHAR_LENGTH(roomRef),CONCAT('room ',leaseRoomName))
                     ELSE withLease END COLLATE utf8mb4_bin AS details
            FROM namedLeases
            """.formatted(DESCRIBED_ENTRIES, PAYMENT_NUMBER, LEASE_NUMBER, LEASE_ROOM_NAME);

    private final JdbcTemplate jdbc;

    public AdminActivityLog(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public record Entry(long id, String account, String email, String action, String details,
                        String ipAddress, String recordedAt, String roomName, String role,
                        String tenantName, String relatedRoomName, String requestedRoomName) {}

    public record Page(List<Entry> rows, long total, long page) {}

    public Page list(String query, int requestedPage, int pageSize) {
        String search = query.strip().toLowerCase(Locale.ROOT);
        String matchingEntries = " FROM (" + ENTRIES + ") entries"
                + (search.isEmpty() ? "" : " WHERE LOCATE(?,LOWER(CONCAT_WS(' ',id,account,actorRole,email,action,details,roomName,ipAddress)))>0");
        Object[] filters = search.isEmpty() ? new Object[0] : new Object[]{search};
        Long count = jdbc.queryForObject("SELECT COUNT(*)" + matchingEntries, Long.class, filters);
        long total = count == null ? 0 : count;
        long page = Math.min(requestedPage, Math.max(0, (total - 1) / pageSize));
        String sql = "SELECT *" + matchingEntries + " ORDER BY id DESC LIMIT ? OFFSET ?";
        Object[] parameters = search.isEmpty()
                ? new Object[]{pageSize, page * pageSize}
                : new Object[]{search, pageSize, page * pageSize};
        List<Entry> rows = jdbc.query(sql, this::mapEntry, parameters);
        return new Page(rows, total, page);
    }

    public Optional<Entry> find(long id) {
        return jdbc.query(ENTRIES + " WHERE id=?", this::mapEntry, id).stream().findFirst();
    }

    private Entry mapEntry(ResultSet row, int index) throws SQLException {
        return new Entry(row.getLong("id"), row.getString("account"), row.getString("email"),
                row.getString("action"), row.getString("details"), row.getString("ipAddress"),
                Instant.ofEpochSecond(row.getLong("recordedAt")).toString(), row.getString("roomName"), row.getString("actorRole"),
                row.getString("tenantName"), row.getString("relatedRoomName"), row.getString("requestedRoomName"));
    }

    public void record(String action, String label, String entity, Long id, String details) {
        record(actorId(), action, label, entity, id, details);
    }

    public void record(long actorId, String action, String label, String entity, Long id, String details) {
        jdbc.update(requireNonNull("""
                INSERT INTO audit_logs (user_id,action,entity_type,entity_id,details_json,ip_address)
                SELECT u.user_id,?,a.entity_type,a.entity_id,
                       JSON_OBJECT('account',u.username,'email',u.email,'role',r.name,'actionLabel',?,'summary',?,
                           'roomName',%s,'tenantName',COALESCE(t.full_name,pt.full_name),'paymentNumber',%s,
                           'leaseNumber',%s,'leaseRoomName',%s,
                           'occupiedRoomName',NULLIF(%s,''),'requestedRoomName',NULLIF(%s,'')),?
                FROM users u JOIN roles r ON r.role_id=u.role_id CROSS JOIN (SELECT ? AS entity_type,? AS entity_id) a
                LEFT JOIN leases l ON a.entity_type='lease' AND l.lease_id=a.entity_id
                LEFT JOIN rooms lr ON lr.room_id=l.room_id
                LEFT JOIN tenant_documents d ON a.entity_type='tenant_document' AND d.document_id=a.entity_id
                LEFT JOIN tenant_profiles t ON t.tenant_id=CASE WHEN a.entity_type='tenant' THEN a.entity_id
                                                               ELSE COALESCE(l.tenant_id,d.tenant_id) END
                LEFT JOIN rooms occupied ON occupied.room_id=(
                    SELECT active.room_id FROM leases active
                    WHERE a.entity_type='tenant' AND active.tenant_id=t.tenant_id
                      AND active.lease_status='active' AND active.is_deleted=FALSE
                    ORDER BY active.start_date DESC,active.lease_id DESC LIMIT 1)
                LEFT JOIN rooms requested ON a.entity_type='tenant' AND t.tenant_status='pending'
                    AND requested.room_id=t.requested_room_id
                LEFT JOIN payments p ON a.entity_type='payment' AND p.payment_id=a.entity_id
                LEFT JOIN tenant_profiles pt ON pt.tenant_id=p.tenant_id
                WHERE u.user_id=?
                """.formatted(RESOLVED_ROOM_NAME,PAYMENT_NUMBER,LEASE_NUMBER,LEASE_ROOM_NAME,
                LEASE_ROOM_NAME.replace("lr.", "occupied."), LEASE_ROOM_NAME.replace("lr.", "requested."))),
                "admin_" + action, label, details, ipAddress(), entity, id, actorId);
    }

    long actorId() {
        return ((Number) request().getAttribute(SessionAuthenticationFilter.USER_ID_ATTRIBUTE)).longValue();
    }

    String ipAddress() {
        return request().getRemoteAddr();
    }

    private HttpServletRequest request() {
        return ((ServletRequestAttributes) RequestContextHolder.currentRequestAttributes()).getRequest();
    }
}
