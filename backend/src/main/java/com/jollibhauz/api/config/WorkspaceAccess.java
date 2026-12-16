package com.jollibhauz.api.config;

import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
final class WorkspaceAccess {
    private final boolean required;
    private final byte[] secret;

    WorkspaceAccess(@Value("${app.workspace.gateway-required:false}") boolean required,
            @Value("${app.workspace.gateway-secret:}") String secret) {
        this.required = required;
        this.secret = secret.getBytes(StandardCharsets.UTF_8);
        if (required && !secret.matches("[a-fA-F0-9]{64}")) {
            throw new IllegalStateException("Set WORKSPACE_GATEWAY_SECRET to a random 64-character hexadecimal secret");
        }
    }

    boolean allowed(SessionService.Account account, HttpServletRequest request) {
        if (!required || "tenant".equals(account.role())) return true;
        String proof = request.getHeader("X-Jolli-Gateway");
        String email = request.getHeader("X-Jolli-Verified-Email");
        return proof != null && proof.length() == 64 && email != null && email.equalsIgnoreCase(account.email())
                && MessageDigest.isEqual(secret, proof.getBytes(StandardCharsets.UTF_8));
    }
}
