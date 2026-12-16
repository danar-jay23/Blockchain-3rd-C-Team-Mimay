package com.jollibhauz.api.config;

import java.net.URI;
import java.nio.file.Path;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

@Component
@Profile("production")
final class ProductionConfiguration {
    private static final Set<String> LOCAL_DATABASE_HOSTS = Set.of("localhost", "127.0.0.1", "[::1]");
    private static final Pattern VERIFIED_MYSQL_TLS =
            Pattern.compile("(?:^|&)sslMode=VERIFY_IDENTITY(?:&|$)");

    ProductionConfiguration(@Value("${spring.datasource.url}") String database,
            @Value("${spring.datasource.username}") String databaseUser,
            @Value("${app.cors.allowed-origin}") String origin,
            @Value("${app.upload-dir}") String uploadDir) {
        if (databaseUser.isBlank() || "root".equalsIgnoreCase(databaseUser.strip())) {
            throw new IllegalStateException("Set DB_USERNAME to a dedicated MySQL account in production");
        }
        URI frontend = URI.create(origin);
        if (!"https".equalsIgnoreCase(frontend.getScheme()) || frontend.getHost() == null
                || !frontend.getPath().isEmpty() || frontend.getUserInfo() != null
                || frontend.getQuery() != null || frontend.getFragment() != null) {
            throw new IllegalStateException("Set FRONTEND_URL to the HTTPS frontend origin without a trailing slash");
        }
        if (!Path.of(uploadDir).isAbsolute()) {
            throw new IllegalStateException("Set UPLOAD_DIR to an absolute path on private storage");
        }
        if (!database.startsWith("jdbc:mysql://")) {
            throw new IllegalStateException("Set DB_URL to a MySQL JDBC URL");
        }
        URI mysql = URI.create(database.substring("jdbc:".length()));
        String host = mysql.getHost();
        if (host == null || (!LOCAL_DATABASE_HOSTS.contains(host.toLowerCase(java.util.Locale.ROOT))
                && !VERIFIED_MYSQL_TLS.matcher(java.util.Objects.toString(mysql.getRawQuery(), "")).find())) {
            throw new IllegalStateException("Remote MySQL connections require sslMode=VERIFY_IDENTITY in DB_URL");
        }
    }
}
