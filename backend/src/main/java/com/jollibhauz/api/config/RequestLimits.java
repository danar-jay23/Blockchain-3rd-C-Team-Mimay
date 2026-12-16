package com.jollibhauz.api.config;

import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import org.springframework.stereotype.Component;

@Component
public class RequestLimits {
    private static final int MAX_BUCKETS = 10000;
    private final Map<String, Window> windows = new HashMap<>();
    private long nextCleanup;

    private record Window(long resetAt, int requests) {}

    public boolean loginAccountAllowed(String identifier) {
        return accept("account:" + identifier.strip().toLowerCase(Locale.ROOT), 15, 60000);
    }

    boolean allows(String method, String path, String address) {
        if ("PUT".equals(method) && "/api/profile/workspace".equals(path))
            return accept("sensitive:" + address, 20, 600000);
        if (!"POST".equals(method)) return true;
        if ("/api/auth/login".equals(path) || "/api/auth/google".equals(path))
            return accept("login:" + address, 30, 60000);
        if ("/api/auth/register".equals(path))
            return accept("register:" + address, 5, 600000);
        if ("/api/public/inquiries".equals(path))
            return accept("inquiry:" + address, 10, 600000);
        if (path.matches("/api/(public|profile)/rooms/[^/]+/applications/?"))
            return accept("application:" + address, 8, 600000);
        if ("/api/profile/password/code".equals(path))
            return accept("sensitive:" + address, 20, 600000);
        return true;
    }

    private synchronized boolean accept(String key, int limit, long durationMillis) {
        long now = System.currentTimeMillis();
        if (now >= nextCleanup) {
            windows.values().removeIf(window -> window.resetAt() <= now);
            nextCleanup = now + 30000;
        }
        Window window = windows.get(key);
        if (window == null || now >= window.resetAt()) {
            if (window == null && windows.size() >= MAX_BUCKETS) return false;
            windows.put(key, new Window(now + durationMillis, 1));
            return true;
        }
        if (window.requests() >= limit) return false;
        windows.put(key, new Window(window.resetAt(), window.requests() + 1));
        return true;
    }
}
