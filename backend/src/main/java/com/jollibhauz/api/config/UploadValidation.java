package com.jollibhauz.api.config;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.Files;
import org.springframework.web.multipart.MultipartFile;

/** Checks file signatures instead of trusting browser-supplied names or MIME types. */
public final class UploadValidation {
    private UploadValidation() {}

    public static String imageMimeType(MultipartFile file) throws IOException {
        byte[] header = header(file, 12);
        if (header.length >= 8 && (header[0] & 0xff) == 0x89 && header[1] == 0x50
                && header[2] == 0x4e && header[3] == 0x47 && header[4] == 0x0d
                && header[5] == 0x0a && header[6] == 0x1a && header[7] == 0x0a) return "image/png";
        if (header.length >= 3 && (header[0] & 0xff) == 0xff && (header[1] & 0xff) == 0xd8
                && (header[2] & 0xff) == 0xff) return "image/jpeg";
        if (header.length >= 12 && header[0] == 'R' && header[1] == 'I' && header[2] == 'F'
                && header[3] == 'F' && header[8] == 'W' && header[9] == 'E'
                && header[10] == 'B' && header[11] == 'P') return "image/webp";
        return null;
    }

    /** Resolves uploads within their own category and record directory. */
    public static Path resolveConfined(String uploadDir, String storedPath, String category, long ownerId) throws IOException {
        if (storedPath == null) return null;
        Path root = Paths.get(uploadDir).toAbsolutePath().normalize();
        Path ownerPath = Path.of(category, Long.toString(ownerId));
        Path ownerRoot = root.resolve(ownerPath);
        String normalized = storedPath.replace('\\', '/');
        Path saved = Paths.get(storedPath);
        Path candidate;
        if (saved.isAbsolute()) candidate = saved.normalize();
        else {
            String prefix = Paths.get(uploadDir).normalize().toString().replace('\\', '/');
            String relative = normalized;
            if (normalized.startsWith(prefix + "/")) {
                relative = normalized.substring(prefix.length() + 1);
            } else if (normalized.startsWith("uploads/")) {
                relative = normalized.substring("uploads/".length());
            }
            candidate = root.resolve(relative).normalize();
        }
        if (!candidate.startsWith(ownerRoot) || !Files.isRegularFile(candidate)) return null;
        Path realOwner = root.toRealPath().resolve(ownerPath);
        Path realFile = candidate.toRealPath();
        return realFile.startsWith(realOwner) ? realFile : null;
    }

    private static byte[] header(MultipartFile file, int maximum) throws IOException {
        try (InputStream input = file.getInputStream()) { return input.readNBytes(maximum); }
    }
}
