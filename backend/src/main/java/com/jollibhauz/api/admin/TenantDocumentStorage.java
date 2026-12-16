package com.jollibhauz.api.admin;

import com.jollibhauz.api.config.UploadValidation;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

@Service
public class TenantDocumentStorage {
    private final JdbcTemplate jdbc;
    private final Path uploadDir;

    public TenantDocumentStorage(JdbcTemplate jdbc, @Value("${app.upload-dir:uploads}") String uploadDir) {
        this.jdbc = jdbc;
        this.uploadDir = Path.of(uploadDir);
    }

    public String store(long tenantId, String name, MultipartFile file) {
        if (name == null || name.isBlank() || name.strip().length() > 120) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter a document name of up to 120 characters.");
        }
        if (file == null || file.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose a file to upload");
        }
        if (file.getSize() > 5 * 1024 * 1024) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Each document must be 5 MB or smaller");
        }

        String mime;
        try {
            mime = UploadValidation.imageMimeType(file);
        } catch (IOException ex) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Could not read uploaded document");
        }
        if (mime == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Documents must be JPG, PNG, or WebP files");
        }
        String extension = switch (mime) {
            case "image/jpeg" -> ".jpg";
            case "image/png" -> ".png";
            case "image/webp" -> ".webp";
            default -> throw new IllegalStateException("Unsupported document image type");
        };
        String storedName = UUID.randomUUID() + extension;
        Path storedPath = Path.of("tenant-documents", Long.toString(tenantId), storedName);
        Path destination = uploadDir.resolve(storedPath).toAbsolutePath().normalize();
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCompletion(int status) {
                    if (status != STATUS_COMMITTED) deleteFile(destination);
                }
            });
        }
        try {
            Files.createDirectories(destination.getParent());
            file.transferTo(destination);
            jdbc.update("INSERT INTO tenant_documents (tenant_id,document_name,file_path,mime_type) VALUES (?,?,?,?)",
                    tenantId, name.strip(), storedPath.toString().replace('\\', '/'), mime);
            return storedName;
        } catch (IOException | RuntimeException ex) {
            deleteFile(destination);
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "Document upload failed", ex);
        }
    }

    private void deleteFile(Path path) {
        try {
            Files.deleteIfExists(path);
        } catch (IOException e) {
            // Keep the upload or transaction error that prompted cleanup.
        }
    }
}
