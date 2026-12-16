function limitPhoneDigits(event) {
  const input = event.currentTarget;
  const digits = input.value.replace(/[^0-9]/g, "").slice(0, 11);
  if (input.value !== digits) {
    const cursor = input.value.slice(0, input.selectionStart).replace(/[^0-9]/g, "").length;
    input.value = digits;
    input.setSelectionRange(cursor, cursor);
  }
}

export const phoneField = { type: "tel", inputMode: "numeric", pattern: "[0-9]{0,11}", onChange: limitPhoneDigits };

export const profileFields = [
  { name: "fullName", label: "Full name", maxLength: 150, autoComplete: "name", required: true },
  { name: "email", label: "Email address", type: "email", maxLength: 254, autoComplete: "email", required: true },
  { name: "phone", label: "Phone", ...phoneField, autoComplete: "tel" },
  { name: "gender", label: "Gender", options: [["", "Select gender"], ["male", "Male"], ["female", "Female"]] },
  { name: "address", label: "Address", maxLength: 500, autoComplete: "street-address" },
];

export function contactValues(profile) {
  return Object.fromEntries(profileFields.map(({ name }) => [name, profile[name] ?? ""]));
}
