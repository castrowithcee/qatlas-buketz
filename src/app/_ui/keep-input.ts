/**
 * Keeps what was just entered into a field until React has seen it. Safari runs waiting promises between two
 * listeners of the same event. When the answer of a request is among them, React draws at once and puts the former
 * value back into the field, and what was entered is gone without a trace.
 */
export function keepInput(window: Window) {
  let entered: { event: Event; value: string } | null = null;
  // The promises run once the first listener is done, so the second one sees what they did. On the window, because
  // React listens below it.
  window.addEventListener(
    "input",
    (event) => {
      const { target } = event;
      entered = isField(target) ? { event, value: target.value } : null;
    },
    true,
  );
  window.addEventListener(
    "input",
    (event) => {
      const { target } = event;
      if (entered?.event !== event || !isField(target)) return;
      const { value } = entered;
      entered = null;
      if (target.value === value) return;
      // Past the setter that React puts on the field itself, or it would take the value for its own.
      Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(target),
        "value",
      )!.set!.call(target, value);
    },
    true,
  );
}

const isField = (
  target: EventTarget | null,
): target is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement =>
  target instanceof HTMLInputElement ||
  target instanceof HTMLTextAreaElement ||
  target instanceof HTMLSelectElement;
