import { useEffect, useState } from "react";
import { expireSession, sessionExpiresAt, SESSION_EXPIRED_EVENT, SESSION_STORAGE_KEY } from "./api";

export const readSessionToken = () => {
  const token = localStorage.getItem(SESSION_STORAGE_KEY)?.trim() || null;
  return sessionExpiresAt(token) > Date.now() ? token : null;
};

export function useSession() {
  const [token, setToken] = useState(readSessionToken);
  const [expired, setExpired] = useState(() =>
    Boolean(localStorage.getItem(SESSION_STORAGE_KEY)) && !readSessionToken());

  function syncSession() {
    setToken(readSessionToken());
    setExpired(false);
  }

  useEffect(() => {
    function onExpired() {
      setToken(null);
      setExpired(true);
    }
    function onStorage(event) {
      if (event.storageArea !== localStorage || (event.key !== SESSION_STORAGE_KEY && event.key !== null)) return;
      const current = readSessionToken();
      setToken(current);
      setExpired(false);
    }
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  useEffect(() => {
    const stored = localStorage.getItem(SESSION_STORAGE_KEY);
    if (stored && sessionExpiresAt(stored) <= Date.now()) {
      expireSession(stored);
      return;
    }
    if (!token) return;
    const checkExpiry = () => {
      const current = localStorage.getItem(SESSION_STORAGE_KEY);
      if (current === token && sessionExpiresAt(current) <= Date.now()) expireSession(current);
    };
    const timer = window.setTimeout(checkExpiry, Math.max(0, sessionExpiresAt(token) - Date.now()));
    document.addEventListener("visibilitychange", checkExpiry);
    window.addEventListener("focus", checkExpiry);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", checkExpiry);
      window.removeEventListener("focus", checkExpiry);
    };
  }, [token]);

  return { token, expired, syncSession };
}
