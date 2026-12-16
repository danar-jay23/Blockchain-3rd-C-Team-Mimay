import PasswordField from "./PasswordField";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, Building2, KeyRound, ShieldCheck, X } from "lucide-react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { api, SESSION_STORAGE_KEY } from "../lib/api";
import { useSession } from "../lib/useSession";

let googleScriptPromise;
let googleInitializedClientId = null;
let googleCredentialHandler = null;

function loadGoogleIdentity() {
  if (window.google?.accounts?.id)
    return Promise.resolve(window.google.accounts.id);
  if (!googleScriptPromise) {
    googleScriptPromise = new Promise((resolve, reject) => {
      let script = document.querySelector(
        'script[src="https://accounts.google.com/gsi/client"]',
      );
      const failed = () => {
        clearTimeout(timeout);
        script?.remove();
        reject(new Error("Google sign-in could not load. Check your connection and try again."));
      };
      const loaded = () => {
        clearTimeout(timeout);
        if (window.google?.accounts?.id) resolve(window.google.accounts.id);
        else failed();
      };
      const timeout = setTimeout(failed, 15000);
      if (script) {
        script.addEventListener("load", loaded, { once: true });
        script.addEventListener("error", failed, { once: true });
        // The script may have finished loading between the initial check and listener registration.
        if (window.google?.accounts?.id) loaded();
        return;
      }
      script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.onload = loaded;
      script.onerror = failed;
      document.head.appendChild(script);
    }).catch((error) => {
      googleScriptPromise = undefined;
      throw error;
    });
  }
  return googleScriptPromise;
}

function rememberSession(result) {
  localStorage.setItem("jolli_username", result.username);
  localStorage.setItem("jolli_role", result.role);
  localStorage.setItem(SESSION_STORAGE_KEY, result.token);
}

function GoogleSignInButton({ onCredential }) {
  const container = useRef(null);
  const callback = useRef(onCredential);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim();
  callback.current = onCredential;
  useEffect(() => {
    const mount = container.current;
    if (!clientId || !mount) return;
    let cancelled = false;
    let widthObserver;
    const handler = (credential) => callback.current(credential);
    googleCredentialHandler = handler;
    loadGoogleIdentity()
      .then((googleId) => {
        if (cancelled) return;
        if (googleInitializedClientId !== clientId) {
          googleId.initialize({
            client_id: clientId,
            callback: (response) =>
              googleCredentialHandler?.(response.credential),
          });
          googleInitializedClientId = clientId;
        }
        let renderedWidth = 0;
        function renderButton() {
          const width = mount.clientWidth;
          if (!width || width === renderedWidth) return;
          renderedWidth = width;
          mount.replaceChildren();
          googleId.renderButton(mount, {
            theme: "outline",
            size: "large",
            shape: "pill",
            width: String(width),
            text: "continue_with",
          });
        }
        renderButton();
        widthObserver = new ResizeObserver(renderButton);
        widthObserver.observe(mount);
      })
      .catch((error) => {
        if (!cancelled) setLoadError(error.message);
      });
    return () => {
      cancelled = true;
      widthObserver?.disconnect();
      if (googleCredentialHandler === handler) googleCredentialHandler = null;
    };
  }, [attempt, clientId]);
  if (!clientId) return null;
  if (loadError) {
    return (
      <div className="text-center text-sm">
        <p role="status">{loadError}</p>
        <button type="button" className="mt-1 underline" onClick={() => {
          setLoadError("");
          setAttempt((value) => value + 1);
        }}>
          Retry Google sign-in
        </button>
      </div>
    );
  }
  return (
    <div className="relative mx-auto h-12 w-full max-w-[340px]">
      <div className="absolute inset-0 flex items-center justify-center" ref={container} />
    </div>
  );
}

function AuthFrame({ eyebrow, title, description, children, sideTitle }) {
  return (
    <div className="grid min-h-screen bg-[#faf8f5] lg:grid-cols-2">
      <section className="relative hidden overflow-hidden bg-[#173f33] p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <Link
          to="/"
          className="flex items-center gap-3 text-sm font-black tracking-[.15em]"
        >
          <Building2 /> JOLLI BHAUZ
        </Link>
        <div className="relative z-10 max-w-xl">
          <p className="text-xs font-bold uppercase tracking-[.2em] text-[#c5d8c8]">
            A place to settle in
          </p>
          <h1 className="mt-5 font-serif text-6xl leading-[1.06]">
            {sideTitle}
            <br />
            <span className="italic text-[#d6c6a8]">starts here.</span>
          </h1>
          <p className="mt-6 max-w-md text-lg leading-8 text-white/65">
            Your home base for a comfortable stay in Daet.
          </p>
          <div className="mt-12 flex gap-3 text-sm text-white/75">
            <ShieldCheck size={18} /> Secure account access
          </div>
        </div>
        <div className="absolute -bottom-32 -right-20 size-[540px] rounded-full border border-white/15" />
        <p className="text-sm text-white/40">
          © 2026 Jolli BHauz · Daet, Camarines Norte
        </p>
      </section>
      <section className="flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-md">
          <Link
            to="/"
            className="text-sm font-black tracking-[.15em] text-emerald-950 lg:hidden"
          >
            JOLLI BHAUZ
          </Link>
          <div className="mt-12 lg:mt-0">
            <span className="grid size-12 place-items-center rounded-2xl bg-[#e7efe7] text-emerald-900">
              <KeyRound size={22} />
            </span>
            <p className="mt-8 text-xs font-bold uppercase tracking-[.2em] text-emerald-800">
              {eyebrow}
            </p>
            <h2 className="mt-3 text-3xl font-semibold tracking-tight">
              {title}
            </h2>
            <p className="mt-2 text-stone-500">{description}</p>
          </div>
          {children}
          <Link
            to="/"
            className="mt-8 inline-flex items-center gap-2 text-sm font-semibold text-emerald-900"
          >
            Back to website <ArrowRight size={15} />
          </Link>
        </div>
      </section>
    </div>
  );
}

export function AuthModal({ initialMode = "login", sessionExpired = false, onClose }) {
  const navigate = useNavigate();
  const [mode, setMode] = useState(initialMode);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [invalidField, setInvalidField] = useState(null);
  const login = mode === "login";

  useLayoutEffect(() => {
    const root = document.documentElement;
    const { overflowY, scrollbarGutter } = root.style;
    if (window.innerWidth > root.clientWidth) root.style.scrollbarGutter = "stable";
    root.style.overflowY = "hidden";
    return () => {
      root.style.overflowY = overflowY;
      root.style.scrollbarGutter = scrollbarGutter;
    };
  }, []);

  function complete(result) {
    rememberSession(result);
    onClose();
    navigate(["admin", "staff"].includes(result.role) ? "/admin" : "/");
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setInvalidField(null);
    const form = new FormData(event.currentTarget);
    const data = Object.fromEntries(form.entries());
    try {
      if (login) {
        complete(
          await api("/api/auth/login", {
            method: "POST",
            body: JSON.stringify({
              username: data.username,
              password: data.password,
            }),
          }),
        );
      } else {
        if (data.password !== data.confirmPassword)
          throw new Error("The passwords do not match.");
        complete(
          await api("/api/auth/register", {
            method: "POST",
            body: JSON.stringify({
              fullName: data.fullName,
              username: data.username,
              email: data.email,
              password: data.password,
            }),
          }),
        );
      }
    } catch (e) {
      setInvalidField(e.field ?? null);
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function googleSuccess(credential) {
    setError("");
    setBusy(true);
    try {
      complete(
        await api("/api/auth/google", {
          method: "POST",
          body: JSON.stringify({ credential }),
        }),
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center overflow-x-hidden overflow-y-auto overscroll-contain bg-stone-950/55 p-4 [scrollbar-gutter:stable_both-edges]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        className="relative my-auto w-full max-w-md shrink-0 rounded-3xl bg-[#faf8f5] p-6 shadow-2xl sm:p-8"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close sign-in dialog"
          className="absolute right-5 top-5 grid size-9 place-items-center rounded-full text-stone-500 hover:bg-stone-200"
        >
          <X size={18} />
        </button>
        <span className="grid size-11 place-items-center rounded-2xl bg-[#e7efe7] text-emerald-900">
          <KeyRound size={20} />
        </span>
        <p className="mt-5 text-xs font-bold uppercase tracking-[.2em] text-emerald-800">
          Jolli BHauz account
        </p>
        <h2 id="auth-modal-title" className="mt-2 text-2xl font-semibold">
          {login ? "Sign in" : "Create an account"}
        </h2>
        <p className="mt-2 text-sm text-stone-500">
          {login
            ? sessionExpired
              ? "Your session expired. Please sign in again."
              : "Sign in with your username, email, or Google account."
            : "Create your website account to get started."}
        </p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          {!login && (
            <label className="block text-sm font-semibold">
              Full name
              <input
                name="fullName"
                required
                className="mt-2 w-full rounded-xl border border-stone-200 bg-white px-4 py-3 font-normal outline-none focus:border-emerald-800"
              />
            </label>
          )}
          <label className="block text-sm font-semibold">
            {login ? "Username or email" : "Username"}
            <input
              name="username"
              required
              minLength={login ? undefined : 3}
              autoComplete="username"
              aria-invalid={invalidField === "username"}
              aria-describedby={
                invalidField === "username" ? "signin-credentials-error" : undefined
              }
              onChange={() => {
                setInvalidField(null);
                setError("");
              }}
              className={`mt-2 w-full rounded-xl border bg-white px-4 py-3 font-normal outline-none ${invalidField === "username" ? "border-red-500 focus:border-red-600" : "border-stone-200 focus:border-emerald-800"}`}
              placeholder={
                login ? "Your username or email" : "Choose a username"
              }
            />
          </label>
          {!login && (
            <label className="block text-sm font-semibold">
              Email
              <input
                name="email"
                type="email"
                required
                autoComplete="email"
                className="mt-2 w-full rounded-xl border border-stone-200 bg-white px-4 py-3 font-normal outline-none focus:border-emerald-800"
                placeholder="you@example.com"
              />
            </label>
          )}
          <PasswordField key={mode} label="Password"
              name="password"
              required
              minLength={login ? undefined : 8}
              aria-invalid={invalidField === "password"}
              aria-describedby={
                invalidField === "password" ? "signin-credentials-error" : undefined
              }
              onChange={() => {
                setInvalidField(null);
                setError("");
              }}
              className={`w-full rounded-xl border bg-white pl-4 pr-12 py-3 font-normal outline-none ${invalidField === "password" ? "border-red-500 focus:border-red-600" : "border-stone-200 focus:border-emerald-800"}`}
              placeholder="Enter your password"
          />
          {!login && (
            <PasswordField label="Confirm password"
                name="confirmPassword"
                required
                minLength="8"
                className="w-full rounded-xl border border-stone-200 bg-white pl-4 pr-12 py-3 font-normal outline-none focus:border-emerald-800"
                placeholder="Confirm your password"
            />
          )}
          {error && (
            <p
              id={invalidField ? "signin-credentials-error" : undefined}
              role="alert"
              className="rounded-xl bg-red-50 p-3 text-sm text-red-700"
            >
              {error}
            </p>
          )}
          <button
            disabled={busy}
            className="w-full rounded-full bg-emerald-900 px-5 py-3.5 font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
          >
            {busy
              ? login
                ? "Signing in…"
                : "Creating account…"
              : login
                ? "Sign in"
                : "Create account"}{" "}
            <ArrowRight className="ml-2 inline" size={16} />
          </button>
        </form>
        {login && (
          <>
            <div className="my-5 flex items-center gap-3 text-xs text-stone-400">
              <span className="h-px flex-1 bg-stone-200" />
              OR CONTINUE WITH
              <span className="h-px flex-1 bg-stone-200" />
            </div>
            {import.meta.env.VITE_GOOGLE_CLIENT_ID ? (
              <GoogleSignInButton onCredential={googleSuccess} />
            ) : (
              <p className="rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900">
                Google sign-in needs a client ID in frontend/.env.
              </p>
            )}
          </>
        )}
        <p className="mt-6 text-center text-sm text-stone-500">
          {login ? "New here?" : "Already have an account?"}{" "}
          <button
            type="button"
            onClick={() => {
              setMode(login ? "signup" : "login");
              setError("");
              setInvalidField(null);
            }}
            className="font-semibold text-emerald-900 underline underline-offset-2"
          >
            {login ? "Create an account" : "Sign in"}
          </button>
        </p>
      </section>
    </div>
  );
}

export function LoginPage() {
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [invalidField, setInvalidField] = useState(null);
  const signIn = (result) => {
    rememberSession(result);
    navigate(["admin", "staff"].includes(result.role) ? "/admin" : "/");
  };

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setInvalidField(null);
    try {
      signIn(
        await api("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ username, password }),
        }),
      );
    } catch (e) {
      setInvalidField(e.field ?? null);
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function googleSuccess(response) {
    setError("");
    try {
      signIn(
        await api("/api/auth/google", {
          method: "POST",
          body: JSON.stringify({ credential: response.credential }),
        }),
      );
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <AuthFrame
      eyebrow="Tenant and staff access"
      sideTitle="Your next chapter"
      title="Sign in to your account"
      description="Use your username or email and password, or continue with Google. We’ll open the right workspace for your account."
    >
      <form onSubmit={submit} className="mt-8 space-y-5">
        <label className="block text-sm font-semibold">
          Username or email
          <input
            required
            autoComplete="username"
            value={username}
            aria-invalid={invalidField === "username"}
            onChange={(e) => {
              setUsername(e.target.value);
              setInvalidField(null);
              setError("");
            }}
            className={`mt-2 w-full rounded-xl border bg-white px-4 py-3.5 font-normal outline-none ${invalidField === "username" ? "border-red-500 focus:border-red-600" : "border-stone-200 focus:border-emerald-800"}`}
            placeholder="Your username or email"
          />
        </label>
        <PasswordField label="Password"
            required
            value={password}
            aria-invalid={invalidField === "password"}
            onChange={(e) => {
              setPassword(e.target.value);
              setInvalidField(null);
              setError("");
            }}
            className={`w-full rounded-xl border bg-white pl-4 pr-12 py-3.5 font-normal outline-none ${invalidField === "password" ? "border-red-500 focus:border-red-600" : "border-stone-200 focus:border-emerald-800"}`}
            placeholder="Enter your password"
        />
        {error && (
          <p
            role="alert"
            className="rounded-xl bg-red-50 p-3 text-sm text-red-700"
          >
            {error}
          </p>
        )}
        <button
          disabled={busy}
          className="w-full rounded-full bg-emerald-900 px-5 py-3.5 font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
        >
          {busy ? "Signing in…" : "Sign in"}{" "}
          <ArrowRight className="ml-2 inline" size={16} />
        </button>
      </form>
      <>
        <div className="my-5 flex items-center gap-3 text-xs text-stone-400">
          <span className="h-px flex-1 bg-stone-200" />
          OR CONTINUE WITH
          <span className="h-px flex-1 bg-stone-200" />
        </div>
        {import.meta.env.VITE_GOOGLE_CLIENT_ID ? (
          <GoogleSignInButton
            onCredential={(credential) => googleSuccess({ credential })}
          />
        ) : (
          <p className="rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900">
            Google sign-in needs a Google OAuth client ID. Add it as
            VITE_GOOGLE_CLIENT_ID in frontend/.env.
          </p>
        )}
        <p className="mt-6 text-center text-sm text-stone-500">
          New tenant?{" "}
          <Link to="/signup" className="font-semibold text-emerald-900">
            Create an account
          </Link>
        </p>
      </>
    </AuthFrame>
  );
}

export function SignupPage() {
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    const data = Object.fromEntries(form.entries());
    if (data.password !== data.confirmPassword) {
      setError("The passwords do not match.");
      setBusy(false);
      return;
    }
    try {
      const result = await api("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({
          fullName: data.fullName,
          username: data.username,
          email: data.email,
          password: data.password,
        }),
      });
      rememberSession(result);
      navigate("/");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthFrame
      eyebrow="Website account"
      sideTitle="Find your place"
      title="Create an account"
      description="Register to manage your Jolli BHauz stay."
    >
      <form onSubmit={submit} className="mt-8 space-y-4">
        <label className="block text-sm font-semibold">
          Full name
          <input
            name="fullName"
            required
            className="mt-2 w-full rounded-xl border border-stone-200 px-4 py-3 font-normal outline-none focus:border-emerald-800"
          />
        </label>
        <label className="block text-sm font-semibold">
          Username
          <input
            name="username"
            required
            minLength="3"
            className="mt-2 w-full rounded-xl border border-stone-200 px-4 py-3 font-normal outline-none focus:border-emerald-800"
          />
        </label>
        <label className="block text-sm font-semibold">
          Email
          <input
            name="email"
            type="email"
            required
            className="mt-2 w-full rounded-xl border border-stone-200 px-4 py-3 font-normal outline-none focus:border-emerald-800"
          />
        </label>
        <PasswordField label="Password"
            name="password"
            required
            minLength="8"
            className="w-full rounded-xl border border-stone-200 pl-4 pr-12 py-3 font-normal outline-none focus:border-emerald-800"
        />
        <PasswordField label="Confirm password"
            name="confirmPassword"
            required
            minLength="8"
            className="w-full rounded-xl border border-stone-200 pl-4 pr-12 py-3 font-normal outline-none focus:border-emerald-800"
        />
        {error && (
          <p
            role="alert"
            className="rounded-xl bg-red-50 p-3 text-sm text-red-700"
          >
            {error}
          </p>
        )}
        <button
          disabled={busy}
          className="w-full rounded-full bg-emerald-900 px-5 py-3.5 font-semibold text-white disabled:opacity-50"
        >
          {busy ? "Creating account…" : "Create account"}{" "}
          <ArrowRight className="ml-2 inline" size={16} />
        </button>
      </form>
      <p className="mt-6 text-center text-sm text-stone-500">
        Already registered?{" "}
        <Link to="/login" className="font-semibold text-emerald-900">
          Sign in
        </Link>
      </p>
    </AuthFrame>
  );
}

export function RequireRole({ role, children }) {
  const { token, expired } = useSession();
  const current = localStorage.getItem("jolli_role");
  if (!token && expired) {
    return <Navigate to="/" replace state={{ authModal: "login", sessionExpired: true }} />;
  }
  if (!token || !(Array.isArray(role) ? role.includes(current) : current === role))
    return <Navigate to="/login" replace />;
  return <Fragment key={token}>{children}</Fragment>;
}
