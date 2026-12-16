package com.jollibhauz.api.config;

import org.springframework.boot.CommandLineRunner;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

@Component
public class AdminBootstrap implements CommandLineRunner {
    private final JdbcTemplate jdbc;
    private final PasswordEncoder passwordEncoder;
    private final Environment environment;
    private final TransactionTemplate transactions;

    public AdminBootstrap(JdbcTemplate jdbc, PasswordEncoder passwordEncoder, Environment environment,
            TransactionTemplate transactions) {
        this.jdbc = jdbc;
        this.passwordEncoder = passwordEncoder;
        this.environment = environment;
        this.transactions = transactions;
    }

    @Override
    public void run(String... args) {
        String username = environment.getProperty("BOOTSTRAP_ADMIN_USERNAME");
        String email = environment.getProperty("BOOTSTRAP_ADMIN_EMAIL");
        String password = environment.getProperty("BOOTSTRAP_ADMIN_PASSWORD");
        if (username == null || username.isBlank() || email == null || email.isBlank() || password == null || password.isBlank()) return;

        transactions.executeWithoutResult(status -> createFirstAdmin(username.strip(), email.strip(), password));
    }

    private void createFirstAdmin(String username, String email, String password) {
        var matches = jdbc.queryForList("""
                SELECT u.user_id, u.password_hash, u.status, u.username, u.email, r.name AS role_name
                FROM users u JOIN roles r ON r.role_id=u.role_id
                WHERE u.username IN (?, ?) OR u.email IN (?, ?) FOR UPDATE
                """, username, email, username, email);
        if (!matches.isEmpty()) {
            var account = matches.get(0);
            if (matches.size() != 1 || !"admin".equals(account.get("role_name"))) {
                System.err.println("Bootstrap admin configuration conflicts with an existing account.");
                return;
            }
            return;
        }
        Long roleId = jdbc.queryForObject("SELECT role_id FROM roles WHERE name = 'admin'", Long.class);
        if (!jdbc.queryForList("SELECT user_id FROM users WHERE role_id=? LIMIT 1", Long.class, roleId).isEmpty()) return;
        jdbc.update("""
                INSERT INTO users (role_id, username, email, password_hash, status)
                VALUES (?, ?, ?, ?, 'active')
                """, roleId, username, email, passwordEncoder.encode(password));
        System.out.println("Created the configured bootstrap administrator account.");
    }

}
