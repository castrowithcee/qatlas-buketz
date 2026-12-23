import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * What a form is filled with while the page behind it is refreshed. An untouched form follows
 * `latest`. From the first input on it keeps what it was filled with, the version included, so
 * that saving still reports a conflict instead of overwriting what others changed.
 */
export function useDraft<T>(
  latest: T,
  {
    answer,
    unsaved,
    fields,
  }: {
    /** The state of the form's action; every new one ends the draft. */
    answer: unknown;
    /** What the answer left unsaved in the form. */
    unsaved?: T | null;
    /** The texts of the inputs by name: React does not apply a new default to a mounted one. */
    fields: (shown: T) => Record<string, string[]>;
  },
) {
  const ref = useRef<HTMLFormElement>(null);
  const [kept, setKept] = useState<T | null>(null);
  const [seen, setSeen] = useState<unknown>(null);
  if (answer !== seen) {
    setSeen(answer);
    setKept(unsaved ?? null);
  }
  const keep = () => setKept((current) => current ?? latest);

  // Typed before the page was interactive: no event told about it.
  const first = useRef(keep);
  useEffect(() => {
    if (ref.current && edited(ref.current)) first.current();
  }, []);

  useLayoutEffect(() => {
    if (kept === null && ref.current) fill(ref.current, fields(latest));
  });
  // React resets the form after its action, and a select then falls back to its first default.
  useLayoutEffect(() => {
    if (unsaved && ref.current) fill(ref.current, fields(unsaved));
    // Once per answer: later input must stay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answer]);

  /** For a change that no input event tells about, or that the form holds in its state. */
  const edit = (change: (current: T) => T) =>
    setKept((current) => change(current ?? latest));

  return { shown: kept ?? latest, form: { ref, onChange: keep }, edit };
}

/** Changes what differs only, so that focus and cursor stay where they are. */
function fill(form: HTMLFormElement, values: Record<string, string[]>) {
  for (const element of form.elements) {
    if (
      !(element instanceof HTMLInputElement) &&
      !(element instanceof HTMLTextAreaElement) &&
      !(element instanceof HTMLSelectElement)
    ) {
      continue;
    }
    const texts = values[element.name];
    if (!texts || element.type === "hidden") continue;
    if (element.type === "checkbox" || element.type === "radio") {
      const box = element as HTMLInputElement;
      box.checked = texts.includes(box.value);
    } else if (element.value !== (texts[0] ?? "")) {
      element.value = texts[0] ?? "";
    }
  }
}

function edited(form: HTMLFormElement): boolean {
  return [...form.elements].some((element) => {
    if (element instanceof HTMLTextAreaElement) {
      return element.value !== element.defaultValue;
    }
    if (element instanceof HTMLInputElement) {
      if (element.type === "hidden") return false;
      return element.type === "checkbox" || element.type === "radio"
        ? element.checked !== element.defaultChecked
        : element.value !== element.defaultValue;
    }
    if (element instanceof HTMLSelectElement) {
      const preset = [...element.options].find((o) => o.defaultSelected);
      return preset !== undefined && !preset.selected;
    }
    return false;
  });
}
