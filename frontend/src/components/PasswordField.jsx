import { useId, useState } from "react";
import { Eye, EyeOff } from "lucide-react";

export default function PasswordField({ label, ...inputProps }) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-semibold">{label}</label>
      <div className="relative mt-2 text-sm">
        <input {...inputProps} autoComplete={inputProps.autoComplete ?? "off"} spellCheck={false} id={id} type={visible ? "text" : "password"} />
        <button
          type="button"
          aria-label={`${visible ? "Hide" : "Show"} ${label.toLowerCase()}`}
          onClick={() => setVisible(!visible)}
          className="absolute inset-y-0 right-1 flex w-10 items-center justify-center rounded-lg text-stone-500 hover:text-emerald-800 focus-visible:outline-emerald-800"
        >
          <Icon size={18} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
