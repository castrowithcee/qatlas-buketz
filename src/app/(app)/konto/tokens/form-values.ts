/** Empty: the value of the instance. */
function enteredLimit(form: FormData, name: string): number | null {
  const text = String(form.get(name) ?? "").trim();
  return text === "" ? null : Number(text);
}

export const enteredLimits = (form: FormData) => ({
  requests: enteredLimit(form, "requests"),
  changes: enteredLimit(form, "changes"),
  concurrent: enteredLimit(form, "concurrent"),
});

/** What stays in a form after a refusal, by the names of its inputs without the empty ones. */
export function enteredIn(form: FormData): Record<string, string[]> {
  const entered: Record<string, string[]> = {};
  for (const [name, value] of form) {
    if (typeof value !== "string" || value === "" || name.startsWith("$")) {
      continue;
    }
    (entered[name] ??= []).push(value);
  }
  return entered;
}
