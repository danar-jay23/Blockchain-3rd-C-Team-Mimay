export default function ContactField({ field, value, onChange, className }) {
  const { label, options, ...input } = field;
  const props = {
    ...input,
    className,
    value: value ?? "",
    onChange: (event) => {
      input.onChange?.(event);
      onChange(input.name, event.currentTarget.value);
    },
  };
  return (
    <label className="block text-sm font-medium">
      {label}{input.required && " *"}
      {options ? (
        <select {...props}>
          {options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      ) : <input {...props} />}
    </label>
  );
}
