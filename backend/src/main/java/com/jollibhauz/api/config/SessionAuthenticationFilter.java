package com.jollibhauz.api.config;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;

public final class SessionAuthenticationFilter extends OncePerRequestFilter {
    public static final String USER_ID_ATTRIBUTE = "jollibhauz.authenticatedUserId";
    private static final Set<String> SAFE_METHODS = Set.of("GET", "HEAD", "OPTIONS");
    private final SessionService sessions;
    private final RequestLimits limits;
    private final WorkspaceAccess workspaceAccess;

    SessionAuthenticationFilter(SessionService sessions, RequestLimits limits, WorkspaceAccess workspaceAccess) {
        this.sessions = sessions;
        this.limits = limits;
        this.workspaceAccess = workspaceAccess;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
            FilterChain chain) throws ServletException, IOException {
        // A browser can send this header cross-origin only after an allowed CORS preflight.
        if (!SAFE_METHODS.contains(request.getMethod()) && !"1".equals(request.getHeader("X-Jolli-Request"))) {
            response.setStatus(HttpServletResponse.SC_FORBIDDEN);
            response.setContentType("application/json");
            response.getWriter().write("{\"message\":\"Request verification failed.\"}");
            return;
        }
        String path = request.getRequestURI().substring(request.getContextPath().length());
        if (!limits.allows(request.getMethod(), path, request.getRemoteAddr())) {
            response.setStatus(429);
            response.setContentType("application/json");
            response.getWriter().write("{\"message\":\"Too many requests. Try again later.\"}");
            return;
        }
        boolean anonymousRoute = path.startsWith("/api/public/") || "/api/health".equals(path)
                || (path.startsWith("/api/auth/") && !"/api/auth/logout".equals(path));
        String header = anonymousRoute ? null : request.getHeader("Authorization");
        if (header != null && header.regionMatches(true, 0, "Bearer ", 0, 7)) {
            var account = sessions.authenticate(header.substring(7).trim(), request);
            if (account != null && !workspaceAccess.allowed(account, request) && !"/api/auth/logout".equals(path)) {
                response.setStatus(HttpServletResponse.SC_FORBIDDEN);
                response.setContentType("application/json");
                response.getWriter().write("{\"message\":\"Use the verified workspace sign-in to access this page.\"}");
                return;
            }
            if (account != null) {
                String authority = "ROLE_" + account.role().toUpperCase(Locale.ROOT);
                var authentication = new UsernamePasswordAuthenticationToken(account.username(), null,
                        List.of(new SimpleGrantedAuthority(authority)));
                request.setAttribute(USER_ID_ATTRIBUTE, account.id());
                SecurityContextHolder.getContext().setAuthentication(authentication);
            }
        }
        chain.doFilter(request, response);
    }
}
