package com.jollibhauz.api.publicsite;

import static java.util.Objects.requireNonNull;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/public")
public class PublicController {
    private static final String OPEN_SLOTS = """
            CAST(COALESCE(r.capacity,rt.capacity) AS SIGNED) - CAST((
                SELECT COUNT(*) FROM leases l
                WHERE l.room_id=r.room_id AND l.lease_status='active' AND l.is_deleted=FALSE
            ) AS SIGNED)
            - CAST((
                SELECT COUNT(*) FROM tenant_profiles applicant
                WHERE applicant.requested_room_id=r.room_id AND applicant.tenant_status='pending'
                  AND applicant.is_deleted=FALSE AND applicant.application_key IS NOT NULL
            ) AS SIGNED)
            """;

    static final String AVAILABLE_LISTINGS = """
            FROM rooms r JOIN room_types rt ON rt.room_type_id=r.room_type_id
            WHERE r.is_published=TRUE AND r.status IN ('available','occupied') AND
            """ + OPEN_SLOTS + "> 0";

    private final JdbcTemplate jdbc;

    public PublicController(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    public record RoomCard(long roomTypeId, String name, String description, int capacity,
                           BigDecimal monthlyRate, String imageUrl, long availableRooms) {}
    public record InquiryRequest(@NotBlank @jakarta.validation.constraints.Size(max = 150) String fullName,
                                 @jakarta.validation.constraints.Size(max = 11) @jakarta.validation.constraints.Pattern(regexp = "[0-9]*") String phone,
                                 @Email @jakarta.validation.constraints.Size(max = 254) String email,
                                 @jakarta.validation.constraints.Size(max = 100) String tenantTypeOrConcern,
                                 @NotBlank @jakarta.validation.constraints.Size(max = 4000) String message) {}

    @GetMapping("/rooms")
    public List<RoomCard> rooms() {
        return jdbc.query(requireNonNull("""
                SELECT r.room_id AS room_id,
                       COALESCE(NULLIF(TRIM(r.name),''), CONCAT_WS(' - ', NULLIF(TRIM(r.building),''),
                                COALESCE(NULLIF(TRIM(r.category),''),NULLIF(TRIM(r.floor),'')),
                                CONCAT('Room ',TRIM(r.room_code),COALESCE(CONCAT('-',NULLIF(TRIM(r.room_number),'')),'')))) AS room_name,
                       CASE WHEN r.public_summary IS NULL AND r.notes IS NULL THEN rt.description
                            ELSE COALESCE(NULLIF(TRIM(r.public_summary),''),NULLIF(TRIM(r.notes),'')) END AS room_description,
                       COALESCE(r.capacity,rt.capacity) AS room_capacity,
                       COALESCE(r.monthly_rate,rt.base_monthly_rate) AS room_rate,
                       (SELECT CONCAT(rp.photo_id,'?v=',SHA2(rp.image_url,256)) FROM room_photos rp
                        WHERE rp.room_id=r.room_id AND rp.is_primary=TRUE AND rp.show_in_gallery=TRUE
                        ORDER BY rp.photo_id LIMIT 1) AS primary_photo_key,
                       (%s) AS available_rooms
                %s
                ORDER BY r.sort_order,r.room_id
                """.formatted(OPEN_SLOTS, AVAILABLE_LISTINGS)), (rs, rowNum) -> {
            long roomId = rs.getLong("room_id");
            String photoKey = rs.getString("primary_photo_key");
            String imageUrl = photoKey == null ? null : RoomPhotoController.publicPhotoUrl(photoKey);
            return new RoomCard(roomId, rs.getString("room_name"), rs.getString("room_description"),
                    rs.getInt("room_capacity"), rs.getBigDecimal("room_rate"), imageUrl,
                    rs.getLong("available_rooms"));
        });
    }

    @PostMapping("/inquiries")
    public Map<String, Object> submitInquiry(@Valid @RequestBody InquiryRequest request) {
        jdbc.update("""
                INSERT INTO inquiries (full_name, phone, email, tenant_type_or_concern, message)
                VALUES (?, ?, ?, ?, ?)
                """, request.fullName(), request.phone(), request.email(),
                request.tenantTypeOrConcern(), request.message());
        return Map.of("message", "Your message has been sent.");
    }
}
