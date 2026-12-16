package com.jollibhauz.api.publicsite;

import static java.util.Objects.requireNonNull;

import com.jollibhauz.api.config.UploadValidation;
import java.io.IOException;
import java.nio.file.Path;
import java.util.List;
import java.util.Locale;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
public class RoomPhotoController {
    private static final String PUBLIC_PHOTO_VISIBILITY = """
            AND EXISTS (SELECT 1 %s AND r.room_id=rp.room_id)
            AND (rp.is_primary=FALSE OR rp.show_in_gallery=TRUE)
            AND EXISTS (
                SELECT 1 FROM room_photos cover
                WHERE cover.room_id=rp.room_id AND cover.is_primary=TRUE AND cover.show_in_gallery=TRUE
            )
            """.formatted(PublicController.AVAILABLE_LISTINGS);

    private final JdbcTemplate jdbc;
    private final String uploadDir;

    public RoomPhotoController(JdbcTemplate jdbc, @Value("${app.upload-dir:uploads}") String uploadDir) {
        this.jdbc = jdbc;
        this.uploadDir = uploadDir;
    }

    @GetMapping("/api/public/room-images/{photoId}")
    public ResponseEntity<Resource> publicImage(@PathVariable long photoId) {
        return roomImage("""
                SELECT rp.room_id,rp.image_url FROM room_photos rp
                WHERE rp.photo_id=?
                """ + PUBLIC_PHOTO_VISIBILITY, photoId);
    }

    @GetMapping("/api/public/rooms/{roomId}/photos")
    public List<String> publicPhotos(@PathVariable long roomId) {
        return jdbc.query("""
                SELECT CONCAT(rp.photo_id,'?v=',SHA2(rp.image_url,256)) AS photo_key
                FROM room_photos rp WHERE rp.room_id=?
                """ + PUBLIC_PHOTO_VISIBILITY + """
                ORDER BY rp.is_primary DESC, CASE WHEN rp.is_primary THEN 0 ELSE rp.sort_order END, rp.photo_id
                """, (rs, rowNum) -> publicPhotoUrl(rs.getString("photo_key")), roomId);
    }

    static String publicPhotoUrl(String photoKey) {
        return "/api/public/room-images/" + photoKey;
    }

    @GetMapping("/api/admin/room-images/{photoId}")
    public ResponseEntity<Resource> adminImage(@PathVariable long photoId) {
        return roomImage("SELECT room_id,image_url FROM room_photos WHERE photo_id=?", photoId);
    }

    private record Photo(long roomId, String storedPath) {}

    private ResponseEntity<Resource> roomImage(String query, long photoId) {
        Path imagePath;
        try {
            Photo photo = jdbc.queryForObject(requireNonNull(query), (row, i) -> new Photo(row.getLong(1), row.getString(2)), photoId);
            imagePath = photo == null ? null : UploadValidation.resolveConfined(uploadDir, photo.storedPath(), "room-images", photo.roomId());
        } catch (EmptyResultDataAccessException | IllegalArgumentException | IOException e) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Room image not found");
        }
        if (imagePath == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Room image not found");

        String extension = StringUtils.getFilenameExtension(imagePath.getFileName().toString());
        MediaType contentType = switch (extension == null ? "" : extension.toLowerCase(Locale.ROOT)) {
            case "jpg", "jpeg" -> MediaType.IMAGE_JPEG;
            case "png" -> MediaType.IMAGE_PNG;
            case "webp" -> MediaType.parseMediaType("image/webp");
            default -> throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Room image not found");
        };
        return ResponseEntity.ok().contentType(requireNonNull(contentType)).header("X-Content-Type-Options", "nosniff")
                .body(new FileSystemResource(imagePath));
    }
}
