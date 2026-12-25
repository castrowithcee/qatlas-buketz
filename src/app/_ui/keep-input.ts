/**
 * Keeps what was just entered into a field until React has seen it. A browser runs waiting promises between two
 * listeners of the same event, in WebKit also those of an answer that has just come. React then draws at once and
 * puts the former value back into the field, and what was entered is gone without a trace.
 */
export function keepInput(window: Window) {
  let release: (() => void) | null = null;
  // The promises run once the first listener is done, so the second one comes after them. On the window, because
  // React listens below it.
  window.addEventListener(
    "input",
    ({ target }) => {
      // Drawing can bring about another input, before the second listener of this one.
      release?.();
      release = hold(target);
    },
    true,
  );
  window.addEventListener(
    "input",
    () => {
      release?.();
      release = null;
    },
    true,
  );
}

function hold(field: EventTarget | null): (() => void) | null {
  if (field instanceof HTMLSelectElement) {
    const { value } = field;
    return () => {
      const isThere = [...field.options].some((one) => one.value === value);
      if (field.value !== value && isThere) field.value = value;
    };
  }
  if (!(
    field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
  )) {
    return null;
  }
  // React writes through a property of its own on the field. Without it nothing is written, which also leaves the
  // cursor and what the browser cannot read as a number where they are.
  const own = Object.getOwnPropertyDescriptor(field, "value");
  if (!own?.configurable) return null;
  Object.defineProperty(field, "value", { ...own, set() {} });
  return () => Object.defineProperty(field, "value", own);
}
