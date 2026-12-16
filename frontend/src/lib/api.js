const API_BASE = import.meta.env.VITE_API_URL || "";
export const apiUrl = (path) => `${API_BASE}${path}`;
export const SESSION_EXPIRED_EVENT = "jolli:session-expired";
export const ROOMS_UPDATED_KEY = "jolli:rooms-updated";

export const SESSION_STORAGE_KEY = "jolli_token";

export function sessionExpiresAt(token) {
  if (!token) return 0;
  try {
    const payload = token.split(".")[1];
    if (!payload) return 0;
    const expires = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))).exp;
    return Number.isSafeInteger(expires) && expires > 0 ? expires * 1000 : 0;
  } catch {
    return 0;
  }
}

export function clearSession() {
  localStorage.removeItem(SESSION_STORAGE_KEY);
  localStorage.removeItem("jolli_session_expires");
  localStorage.removeItem("jolli_username");
  localStorage.removeItem("jolli_role");
}

export function expireSession(session) {
  if (!session || localStorage.getItem(SESSION_STORAGE_KEY) !== session) return;
  clearSession();
  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
}

export async function signOut() {
  const session = localStorage.getItem(SESSION_STORAGE_KEY);
  if (session && sessionExpiresAt(session) > Date.now()) {
    await api("/api/auth/logout", { method: "POST" });
  }
  if (localStorage.getItem(SESSION_STORAGE_KEY) === session) clearSession();
}

async function request(path, options) {
  const publicRequest = path.startsWith("/api/public/") ||
    (path.startsWith("/api/auth/") && path !== "/api/auth/logout");
  const session = publicRequest ? null : localStorage.getItem(SESSION_STORAGE_KEY);
  if (session && sessionExpiresAt(session) <= Date.now()) {
    expireSession(session);
    const error = new Error("Your session expired. Please sign in again.");
    error.status = 401;
    throw error;
  }
  const isFormData = options.body instanceof FormData;
  const headers = new Headers(options.headers || {});
  if (session) headers.set("Authorization", `Bearer ${session}`);
  const method = (options.method || "GET").toUpperCase();
  if (options.body && !isFormData && !headers.has("Content-Type"))
    headers.set("Content-Type", "application/json");
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) headers.set("X-Jolli-Request", "1");
  const response = await fetch(apiUrl(path), { ...options, headers, credentials: "omit" });
  if (!response.ok) {
    if (response.status === 401) expireSession(session);
    const body = await response.json().catch(() => ({}));
    const message =
      body.message ||
      body.detail ||
      body.error ||
      (response.status === 401
        ? "Your session is missing or expired. Please sign in again."
        : response.status === 403
          ? "Your signed-in account is not assigned the admin role required for this section."
          : `Request failed (${response.status})`);
    const error = new Error(message);
    error.status = response.status;
    error.field = body.field;
    throw error;
  }
  return response;
}

export async function api(path, options = {}) {
  const response = await request(path, options);
  return response.json().catch(() => ({}));
}

export async function apiBlob(path, options = {}) {
  const response = await request(path, options);
  return response.blob();
}

export const money = (value) =>
  new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    maximumFractionDigits: 0,
  }).format(Number(value || 0));

export const shortHash = (value = "") =>
  value.length > 20 ? `${value.slice(0, 10)}…${value.slice(-8)}` : value;
