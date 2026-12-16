import { useRef, useState } from "react";
import { X } from "lucide-react";

export function readTenantDocuments(form) {
  return Array.from(form.querySelectorAll("[data-document-row]"), (row) => ({
    name: row.querySelector("[data-document-name]").value.trim(),
    file: row.querySelector("[data-document-file]").files[0],
  }));
}

export default function TenantDocumentsSection({ application = false, disabled = false }) {
  const [items, setItems] = useState([1]);
  const nextId = useRef(2);
  const accent = application
    ? "border-emerald-700 text-emerald-800 hover:bg-emerald-50"
    : "border-blue-600 text-blue-700 hover:bg-blue-50";
  return (
    <section className={application ? "space-y-3" : "p-5"}>
      <h3 className="font-semibold">Documents</h3>
      <p className="mt-1 text-sm text-stone-500">
        {application ? <strong className="font-bold">Optional.</strong> : "Optional."} JPG, PNG, or WebP, up to 5 MB each.
        {application && " Up to four documents and 20 MB total."}
      </p>
      <div className="mt-4 space-y-3">
        {items.map((id) => (
          <div data-document-row key={id} className="grid gap-3 rounded-xl border border-stone-200 p-4 sm:grid-cols-[1fr_1.3fr_auto]">
            <label className="min-w-0 text-sm font-medium">
              Document name
              <input
                data-document-name
                maxLength={120}
                disabled={disabled}
                className="mt-1.5 w-full rounded-lg border border-stone-200 px-3 py-2.5 font-normal"
                placeholder="e.g. Government ID"
              />
            </label>
            <label className="min-w-0 text-sm font-medium">
              File
              <input
                data-document-file
                type="file"
                accept=".jpg,.jpeg,.png,.webp"
                disabled={disabled}
                className="mt-1.5 w-full rounded-lg border border-stone-200 bg-white px-2 py-2 font-normal"
              />
            </label>
            <button
              type="button"
              onClick={() => setItems((rows) => rows.filter((item) => item !== id))}
              aria-label="Remove document"
              disabled={disabled}
              className="grid size-10 place-items-center self-end rounded-lg border border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-50"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={() => {
          const id = nextId.current++;
          setItems((rows) => [...rows, id]);
        }}
        disabled={disabled || (application && items.length >= 4)}
        className={`mt-4 rounded-lg border px-4 py-2.5 text-sm font-semibold disabled:opacity-50 ${accent}`}
      >
        {items.length ? "Add another document" : "Add document"}
      </button>
    </section>
  );
}
