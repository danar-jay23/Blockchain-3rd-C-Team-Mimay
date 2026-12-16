import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { api, ROOMS_UPDATED_KEY } from "../lib/api";

const AdminInteractions = createContext(null);
export const ADMIN_DATA_CHANGED = "jolli:admin-data-changed";

export async function adminApi(path, options) {
  const result = await api(path, options);
  if (options?.method && options.method !== "GET") {
    window.dispatchEvent(new Event(ADMIN_DATA_CHANGED));
    if (/^\/api\/admin\/rooms(?:\/|$)/.test(path)) {
      try {
        localStorage.setItem(ROOMS_UPDATED_KEY, `${Date.now()}-${Math.random()}`);
      } catch {
        // The landing page also checks for room changes periodically.
      }
    }
  }
  return result;
}

export function useAdminInteractions() {
  return useContext(AdminInteractions);
}

export function useAdminSectionMessage(section) {
  const { key } = useLocation();
  const scope = `${key}:${section}`;
  const [state, setState] = useState(() => ({ scope, id: {}, value: "" }));
  let current = state;
  if (state.scope !== scope) {
    // Use a new identity on every visit so late requests cannot revive old messages.
    current = {
      scope,
      id: {},
      value: state.next?.section === section ? state.next.value : "",
    };
    setState(current);
  }
  const id = current.id;
  const setMessage = useCallback((value) => {
    setState((previous) => previous.id === id && previous.value !== value
      ? { ...previous, value }
      : previous);
  }, [id]);
  const setNextMessage = useCallback((section, value) => {
    setState((previous) => previous.id === id
      ? { ...previous, next: { section, value } }
      : previous);
  }, [id]);
  return [current.value, setMessage, setNextMessage];
}

export function AdminInteractionProvider({ children }) {
  const location = useLocation();
  const [counts, setCounts] = useState({});
  const [prompt, setPrompt] = useState(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const dialog = useRef(null);
  const pending = useRef(null);

  const confirm = useCallback((options) => {
    if (pending.current) return Promise.resolve(false);
    return new Promise((resolve) => {
      pending.current = resolve;
      setSecondsLeft(Math.ceil((options.delayMs || 0) / 1000));
      setPrompt(options);
    });
  }, []);

  const finish = useCallback((accepted) => {
    const resolve = pending.current;
    pending.current = null;
    dialog.current?.close();
    setPrompt(null);
    resolve?.(accepted);
  }, []);

  useEffect(() => {
    if (!prompt) return;
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    if (prompt.delayMs) {
      const deadline = performance.now() + prompt.delayMs;
      const timer = window.setInterval(() => {
        const remaining = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
        setSecondsLeft(remaining);
        if (remaining === 0) window.clearInterval(timer);
      }, 1000);
      return () => window.clearInterval(timer);
    }
  }, [prompt]);

  useEffect(() => {
    if (pending.current) finish(false);
  }, [location.key, finish]);

  useEffect(() => () => {
    pending.current?.(false);
    pending.current = null;
  }, []);

  useEffect(() => {
    let timer;
    let controller;
    const load = () => {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      api("/api/admin/sidebar-counts", { signal: request.signal })
        .then((data) => {
          if (!request.signal.aborted) setCounts(data);
        })
        .catch(() => {});
    };
    const refresh = () => {
      if (document.hidden) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(load, 150);
    };
    load();
    const interval = window.setInterval(refresh, 15_000);
    window.addEventListener(ADMIN_DATA_CHANGED, refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener(ADMIN_DATA_CHANGED, refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(interval);
      window.clearTimeout(timer);
      controller?.abort();
    };
  }, [location.pathname]);

  const waiting = secondsLeft > 0;

  return (
    <AdminInteractions.Provider value={{ confirm, counts }}>
      {children}
      <dialog
        ref={dialog}
        aria-labelledby="admin-confirm-title"
        aria-describedby={prompt?.message ? "admin-confirm-message" : undefined}
        onCancel={(event) => {
          event.preventDefault();
          finish(false);
        }}
        className="m-auto w-[calc(100%_-_2rem)] max-w-md rounded-xl border border-stone-200 bg-white p-0 text-stone-900 shadow-xl backdrop:bg-black/45"
      >
        {prompt && (
          <div className="p-6">
            <h2 id="admin-confirm-title" className="text-lg font-semibold">{prompt.title}</h2>
            {prompt.message && (
              <p id="admin-confirm-message" className={`mt-3 whitespace-pre-line text-sm ${prompt.warning ? "text-amber-800" : "text-stone-600"}`}>
                {prompt.message}
              </p>
            )}
            {waiting && (
              <p id="admin-confirm-delay" className="mt-3 text-sm text-stone-500">
                You can confirm in {secondsLeft} {secondsLeft === 1 ? "second" : "seconds"}.
              </p>
            )}
            <div className="mt-6 flex flex-wrap justify-end gap-3">
              {!prompt.acknowledgeOnly && <button type="button" onClick={() => finish(false)} className="rounded-lg border px-4 py-2 text-sm font-medium">
                Cancel
              </button>}
              <button
                type="button"
                disabled={waiting}
                aria-describedby={waiting ? "admin-confirm-delay" : undefined}
                onClick={() => finish(true)}
                className={`rounded-lg px-4 py-2 text-sm font-semibold text-white ${waiting ? "cursor-not-allowed bg-stone-200 !text-stone-600" : prompt.warning ? "bg-red-700 hover:bg-red-800" : "bg-blue-700 hover:bg-blue-800"}`}
              >
                {prompt.confirmLabel || "Confirm"}
              </button>
            </div>
          </div>
        )}
      </dialog>
    </AdminInteractions.Provider>
  );
}
