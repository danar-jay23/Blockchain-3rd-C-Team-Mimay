import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { api } from "../lib/api";
import { contactValues, phoneField, profileFields } from "../lib/contactFields";
import ContactField from "./ContactField";

const fieldClass = "mt-1.5 w-full rounded-lg border border-stone-200 bg-white px-3 py-2.5 font-normal outline-none focus:border-emerald-700";
const applicationFields = [
  ...profileFields,
  { name: "emergencyContactName", label: "Emergency contact", placeholder: "Optional (e.g. parent or relative)", maxLength: 150 },
  { name: "emergencyContactPhone", label: "Emergency phone", placeholder: "Emergency contact number", ...phoneField },
];

export default function RoomApplicationDialog({ room, signedInTenant, onSubmitted, onClose }) {
  const dialog = useRef(null);
  const submitting = useRef(false);
  const [requestId] = useState(() =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join(""),
  );
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const [startDate, setStartDate] = useState("");
  const [personal, setPersonal] = useState({});

  useLayoutEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  useEffect(() => {
    if (!signedInTenant) return;
    const controller = new AbortController();
    api("/api/profile", { cache: "no-store", signal: controller.signal })
      .then((profile) => {
        if (controller.signal.aborted) return;
        const defaults = contactValues(profile);
        setPersonal((current) => ({ ...defaults, ...current }));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [signedInTenant]);

  async function submit(event) {
    event.preventDefault();
    if (submitting.current) return;
    const form = event.currentTarget;
    setError("");

    const fields = Object.fromEntries(new FormData(form));
    fields.endDate = fields.endDate || null;
    const upload = new FormData();
    upload.append("application", new Blob(
      [JSON.stringify({ ...fields, requestId, documentNames: [] })],
      { type: "application/json" },
    ));
    submitting.current = true;
    setBusy(true);
    try {
      const roomsPath = signedInTenant ? "/api/profile/rooms" : "/api/public/rooms";
      await api(`${roomsPath}/${encodeURIComponent(room.roomTypeId)}/applications`, {
        method: "POST",
        body: upload,
      });
      setSent(true);
      onSubmitted();
    } catch (error) {
      setError(error.message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="room-application-title"
      onClose={onClose}
      onCancel={(event) => { if (submitting.current) event.preventDefault(); }}
      onClick={(event) => {
        const panel = event.currentTarget;
        if (submitting.current || event.target !== panel) return;
        const { left, right, top, bottom } = panel.getBoundingClientRect();
        const { clientX, clientY } = event;
        if (clientX < left || clientX > right || clientY < top || clientY > bottom) {
          panel.close();
        }
      }}
      className="m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-2xl overscroll-contain rounded-2xl bg-white p-0 text-stone-900 shadow-xl backdrop:bg-black/55"
    >
      <header className="flex items-start justify-between gap-3 border-b border-stone-200 px-5 py-4 sm:px-6">
        <div>
          <h2 id="room-application-title" className="text-xl font-semibold">Apply for a room</h2>
          <p className="mt-1 break-words text-sm text-stone-600">{room.name}</p>
        </div>
        <button
          type="button"
          aria-label="Close room application"
          onClick={() => dialog.current.close()}
          disabled={busy}
          className="grid size-9 shrink-0 place-items-center rounded-lg hover:bg-stone-100 disabled:opacity-50"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      {sent ? (
        <div className="space-y-5 p-5 sm:p-6">
          <p role="status" className="rounded-xl bg-emerald-50 p-4 text-emerald-900">
            Your room application has been sent.
          </p>
          <div className="flex justify-end">
            <button type="button" onClick={() => dialog.current.close()} className="rounded-lg bg-emerald-900 px-5 py-2.5 font-semibold text-white">
              Done
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit}>
          <div className="space-y-6 p-5 sm:p-6">
            <fieldset disabled={busy}>
              <legend className="mb-3 font-semibold">Personal and contact info</legend>
              <div className="grid gap-4 sm:grid-cols-2">
                {applicationFields.map((field) => (
                  <ContactField key={field.name} field={field} value={personal[field.name]} className={fieldClass}
                    onChange={(name, value) => setPersonal((current) => ({ ...current, [name]: value }))} />
                ))}
              </div>
            </fieldset>
            <fieldset disabled={busy}>
              <legend className="mb-3 font-semibold">Lease dates</legend>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="text-sm font-medium">
                  Start Date *
                  <input name="startDate" type="date" required className={fieldClass}
                    value={startDate} onChange={(event) => setStartDate(event.target.value)} />
                </label>
                <label className="text-sm font-medium">
                  End Date
                  <input name="endDate" type="date" min={startDate || undefined} className={fieldClass} />
                  <span className="mt-1 block text-xs font-normal text-stone-500">Leave empty for an open-ended lease.</span>
                </label>
              </div>
            </fieldset>
            {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
          </div>
          <div className="flex flex-wrap justify-end gap-3 border-t border-stone-200 bg-stone-50 px-5 py-4 sm:px-6">
            <button type="button" onClick={() => dialog.current.close()} disabled={busy} className="rounded-lg border border-stone-300 px-4 py-2.5 text-sm font-medium disabled:opacity-50">
              Cancel
            </button>
            <button disabled={busy} className="rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">
              {busy ? "Sending…" : "Submit application"}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
