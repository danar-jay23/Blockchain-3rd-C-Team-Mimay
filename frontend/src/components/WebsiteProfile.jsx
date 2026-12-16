import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { UserRound } from "lucide-react";
import PasswordField from "./PasswordField";
import ContactField from "./ContactField";
import SignOutDialog from "./SignOutDialog";
import { api, apiBlob, expireSession, SESSION_STORAGE_KEY, signOut as endSession } from "../lib/api";
import { contactValues, profileFields } from "../lib/contactFields";

const fieldClass = "mt-1.5 w-full rounded-xl border border-stone-200 bg-white px-3 py-2.5 font-normal outline-none focus:border-emerald-700";

function ChangePassword({ workspace }) {
  const passwordWarning = useRef(null);
  const [step, setStep] = useState("closed");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [resendRemaining, setResendRemaining] = useState(0);
  const [codeVersion, setCodeVersion] = useState(0);
  useEffect(() => {
    if (!resendRemaining) return;
    const timer = window.setTimeout(() => setResendRemaining((seconds) => Math.max(0, seconds - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resendRemaining]);
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    const requestCode = step === "password" || event.nativeEvent.submitter?.value === "resend";
    if (fields.password !== fields.confirm) { setMessage("Passwords must match."); return; }
    setBusy(true);
    setMessage("");
    try {
      if (requestCode) {
        const delivery = await api("/api/profile/password/code", { method: "POST", body: JSON.stringify({ password: fields.password, ...(workspace && { currentPassword: fields.currentPassword }) }) });
        setStep("verify");
        setCodeVersion((version) => version + 1);
        setResendRemaining(10);
        setMessage(delivery.email
          ? `Verification email sent to ${delivery.email}. Check Spam if it does not appear in your inbox. The code expires in 1 minute.`
          : "Verification email sent. The code expires in 1 minute.");
      } else {
        const session = localStorage.getItem(SESSION_STORAGE_KEY);
        await api("/api/profile/password", { method: "POST", body: JSON.stringify({ code: fields.code, password: fields.password, ...(workspace && { currentPassword: fields.currentPassword }) }) });
        setStep("closed");
        expireSession(session);
        setMessage("Password changed. Sign in again.");
      }
    } catch (error) {
      if (error.status === 409) passwordWarning.current.showModal();
      else {
        setMessage(error.message);
      }
    }
    finally { setBusy(false); }
  }
  return <section className="mt-6 border-t pt-5">
    <dialog ref={passwordWarning} aria-labelledby="same-password-title"
      className="fixed inset-0 m-auto w-[min(24rem,92vw)] rounded-xl bg-white p-5 shadow-xl backdrop:bg-black/50">
      <h2 id="same-password-title" className="text-lg font-semibold">Choose a different password</h2>
      <p className="my-3 text-sm">The new password matches your current password.</p>
      <button type="button" onClick={() => passwordWarning.current.close()} className="rounded-lg bg-emerald-900 px-4 py-2 text-white">OK</button>
    </dialog>
    {step === "closed" ? <button type="button" className="rounded-xl border border-stone-300 px-4 py-2 text-sm font-semibold hover:bg-stone-50" onClick={() => { setMessage(""); setStep("password"); }}>Change password</button> :
      <form onSubmit={submit} className="grid gap-3">
        {workspace && <PasswordField label="Current password" name="currentPassword" className={fieldClass} autoComplete="current-password" maxLength={72} required />}
        <PasswordField label="New password" name="password" className={fieldClass} autoComplete="new-password" minLength={8} maxLength={72} required />
        <PasswordField label="Confirm new password" name="confirm" className={fieldClass} autoComplete="new-password" required />
        {step === "verify" && <label>Six-digit verification code<input key={codeVersion} className={fieldClass} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>}
        <div className="flex gap-4"><button disabled={busy} aria-busy={busy && step === "password"} className="rounded-lg bg-emerald-900 px-4 py-2 text-white disabled:cursor-not-allowed disabled:opacity-60">{step === "verify" ? (busy ? "Processing..." : "Confirm password change") : (busy ? "Sending..." : "Send verification code")}</button>
          {step === "verify" && <button type="submit" value="resend" formNoValidate disabled={busy || resendRemaining > 0} className="font-semibold text-emerald-900 disabled:cursor-not-allowed disabled:opacity-60">{busy ? "Sending..." : resendRemaining > 0 ? `Resend code (${resendRemaining}s)` : "Resend code"}</button>}
          <button type="button" disabled={busy} onClick={() => { setStep("closed"); setMessage(""); }}>Cancel</button></div>
      </form>}
    {message && <p role="status" className="mt-2 text-sm">{message}</p>}
  </section>;
}

export default function WebsiteProfile() {
  const navigate = useNavigate();
  const username = localStorage.getItem("jolli_username") || "Guest";
  const workspace = ["staff", "admin"].includes(localStorage.getItem("jolli_role"));
  const endpoint = workspace ? "/api/profile/workspace" : "/api/profile";
  const [profile, setProfile] = useState(null);
  const [contact, setContact] = useState({});
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [selectedPhoto, setSelectedPhoto] = useState(null);
  const [removePhoto, setRemovePhoto] = useState(false);
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api(endpoint, { cache: "no-store", signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setProfile(data);
        setContact(workspace ? data : { username: data.username, ...contactValues(data) });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [loadAttempt, endpoint, workspace]);

  useEffect(() => {
    const controller = new AbortController();
    let url;
    const showPhoto = (blob) => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setPreview(url);
    };
    setPreview("");
    if (selectedPhoto) {
      showPhoto(selectedPhoto);
    } else if (profile?.hasPhoto && !removePhoto) {
      apiBlob("/api/profile/photo", { cache: "no-store", signal: controller.signal })
        .then(showPhoto)
        .catch(() => {});
    }
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [profile, selectedPhoto, removePhoto]);

  async function signOut() {
    try {
      await endSession();
      navigate("/");
    } catch (error) {
      setError(error.message);
    }
  }

  function selectPhoto(event) {
    const file = event.currentTarget.files[0];
    event.currentTarget.value = "";
    if (!file) return;
    setNotice("");
    if (file.size > 5 * 1024 * 1024) {
      setError("Profile photos must be 5 MB or smaller.");
      return;
    }
    setError("");
    setRemovePhoto(false);
    setSelectedPhoto(file);
  }

  async function save(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    const body = new FormData();
    body.append("profile", new Blob([JSON.stringify({ ...contact, removePhoto })], { type: "application/json" }));
    if (selectedPhoto) body.append("photo", selectedPhoto);
    try {
      const session = localStorage.getItem(SESSION_STORAGE_KEY);
      const saved = await api(endpoint, { method: "PUT", body });
      setProfile(saved);
      setContact(workspace ? saved : { username: saved.username, ...contactValues(saved) });
      if (workspace && saved.email !== profile.email) {
        expireSession(session);
        navigate("/login", { replace: true });
        return;
      }
      localStorage.setItem("jolli_username", saved.username);
      setSelectedPhoto(null);
      setRemovePhoto(false);
      setNotice("Profile saved.");
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className={`min-h-screen bg-[#f6f7f5] px-5 py-8 sm:py-12 ${workspace ? "grid place-items-center" : ""}`}>
      <section className="mx-auto w-full max-w-2xl rounded-3xl border border-stone-200 bg-white p-5 shadow-sm sm:p-8">
        <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-wider text-emerald-800">My profile</p>
            <h1 className="mt-1 break-words text-2xl font-semibold">Welcome, {profile?.username || profile?.fullName || username}</h1>
          </div>
          <button type="button" onClick={() => setConfirmSignOut(true)} className="rounded-full border border-stone-200 px-4 py-2 text-sm font-semibold hover:bg-stone-50">
            Sign out
          </button>
        </header>
        {error && <p role="alert" className="mb-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        {notice && <p role="status" className="mb-4 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>}
        {profile ? (
          <form onSubmit={save}>
            <fieldset disabled={busy}>
              <div className="mb-6 grid grid-cols-[5rem_minmax(0,1fr)] items-center gap-4 rounded-xl bg-stone-50 p-4 sm:flex sm:flex-wrap">
                {preview ? (
                  <img src={preview} alt="Profile photo" className="size-20 shrink-0 rounded-full object-cover" />
                ) : (
                  <span className="grid size-20 shrink-0 place-items-center rounded-full bg-emerald-100 text-emerald-900">
                    <UserRound size={30} aria-hidden="true" />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <label className="block cursor-pointer text-sm font-medium">
                    <span className="block">Profile photo</span>
                    <input name="photo" type="file" accept=".jpg,.jpeg,.png,.webp" onChange={selectPhoto}
                      className="peer sr-only" />
                    <span className="mt-2 inline-flex rounded-lg border border-stone-200 bg-white px-3 py-2 text-sm peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-emerald-700 peer-disabled:cursor-not-allowed peer-disabled:opacity-50">Choose photo</span>
                  </label>
                  <p className="mt-1 break-all text-xs text-stone-500" title={selectedPhoto?.name}>
                    {selectedPhoto?.name || "JPG, PNG, or WebP, up to 5 MB."}
                  </p>
                  {(selectedPhoto || (profile.hasPhoto && !removePhoto)) && (
                    <button type="button" className="mt-2 block text-left text-sm font-medium text-red-700 hover:underline"
                      onClick={() => selectedPhoto ? setSelectedPhoto(null) : setRemovePhoto(true)}>
                      {selectedPhoto ? "Remove selected photo" : "Remove photo"}
                    </button>
                  )}
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                {(workspace ? [{ name: "username", label: "Username", maxLength: 100, autoComplete: "username", required: true },
                  { ...profileFields[1], label: "Gmail address" }] : [
                    { name: "username", label: "Username", minLength: 3, maxLength: 100,
                      pattern: "[A-Za-z0-9._-]+", autoComplete: "username", required: true },
                    ...profileFields,
                  ]).map((field) => (
                  <ContactField key={field.name} field={field} value={contact[field.name]} className={fieldClass}
                    onChange={(name, value) => setContact((current) => ({ ...current, [name]: value }))} />
                ))}
                {workspace && contact.email?.trim().toLowerCase() !== profile.email.toLowerCase() && (
                  <PasswordField label="Current password" name="currentPassword" className={fieldClass}
                    autoComplete="current-password" maxLength={72} required
                    value={contact.currentPassword || ""}
                    onChange={(event) => setContact({ ...contact, currentPassword: event.target.value })} />
                )}
              </div>
            </fieldset>
            <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
              <Link to="/" className="rounded-full border border-stone-200 px-4 py-2.5 text-sm font-semibold hover:bg-stone-50">Back to website</Link>
              <button disabled={busy} className="rounded-full bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">
                {busy ? "Saving…" : "Save profile"}
              </button>
            </div>
          </form>
        ) : error ? (
          <button type="button" onClick={() => { setError(""); setLoadAttempt((attempt) => attempt + 1); }}
            className="rounded-full border border-stone-200 px-4 py-2.5 text-sm font-semibold hover:bg-stone-50">
            Try again
          </button>
        ) : <p role="status" className="text-sm text-stone-600">Loading profile…</p>}
        {profile && <ChangePassword workspace={workspace} />}
      </section>
      {confirmSignOut && <SignOutDialog onClose={() => setConfirmSignOut(false)} onConfirm={signOut} />}
    </main>
  );
}
