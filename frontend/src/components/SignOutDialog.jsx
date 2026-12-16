import { useLayoutEffect, useRef } from "react";

export default function SignOutDialog({ onClose, onConfirm }) {
  const dialog = useRef(null);
  useLayoutEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  function confirm() {
    dialog.current.close();
    void onConfirm();
  }

  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="sign-out-title" aria-describedby="sign-out-message"
      className="m-auto w-[calc(100%_-_2rem)] max-w-sm rounded-2xl border border-stone-200 bg-white p-6 shadow-xl backdrop:bg-black/45">
      <h2 id="sign-out-title" className="text-lg font-semibold">Sign out?</h2>
      <p id="sign-out-message" className="mt-2 text-sm text-stone-600">You’ll need to sign in again to access your account.</p>
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" autoFocus onClick={() => dialog.current.close()}
          className="rounded-lg border border-stone-200 px-4 py-2 text-sm font-semibold">Cancel</button>
        <button type="button" onClick={confirm}
          className="rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white">Sign out</button>
      </div>
    </dialog>
  );
}
