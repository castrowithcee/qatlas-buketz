import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type Ref,
  type RefObject,
} from "react";

/**
 * What the drawn controls share: a native field, not seen once there is a script, carries the value. It is what a form
 * sends, resets and checks.
 */
type Carrier = HTMLInputElement | HTMLSelectElement;

export const CARRIER_CLASS =
  "pointer-events-none absolute inset-0 size-full min-h-0 min-w-0 opacity-0";

function subscribe(carrier: RefObject<Carrier | null>, onChange: () => void) {
  const field = carrier.current;
  const later = () => queueMicrotask(onChange);
  field?.addEventListener("change", onChange);
  document.addEventListener("reset", later);
  return () => {
    field?.removeEventListener("change", onChange);
    document.removeEventListener("reset", later);
  };
}

/** Its value, undefined on the server. A form that is reset or filled by a script changes it without telling React. */
export const useDrawn = (carrier: RefObject<Carrier | null>) =>
  useSyncExternalStore(
    useCallback((onChange) => subscribe(carrier, onChange), [carrier]),
    () => carrier.current?.value,
    () => undefined,
  );

function leadFocus(field: Carrier, shown: RefObject<HTMLElement | null>) {
  field.focus = (options) => shown.current?.focus(options);
  return () => void Reflect.deleteProperty(field, "focus");
}

/** Its `focus()` leads to what is seen. A phone would open its own picker on a field that has the focus. */
export const useShownFocus = (
  carrier: RefObject<Carrier | null>,
  shown: RefObject<HTMLElement | null>,
  hasScript: boolean,
) =>
  // Before an editor that opens around it gives it the focus.
  useLayoutEffect(
    () => (hasScript ? leadFocus(carrier.current!, shown) : undefined),
    [carrier, shown, hasScript],
  );

/** For `onInvalid`, in place of the message of the browser. */
export function leadToFirst(event: FormEvent) {
  event.preventDefault();
  const field = event.target as Carrier | HTMLTextAreaElement;
  const { form } = field;
  const first = [...(form?.elements ?? [])].find((one) => {
    const { willValidate, validity } = one as HTMLInputElement;
    return willValidate && !validity.valid;
  });
  if (first !== field) return;
  // The browser goes to the first one that it reports itself, after this event.
  setTimeout(() => {
    const active = document.activeElement;
    // A form that is only checked when it is left must not call the focus back.
    const isElsewhere =
      active &&
      !active.contains(form) &&
      !form!.contains(active) &&
      (active as HTMLButtonElement).form !== form;
    if (!isElsewhere) field.focus();
  });
}

/**
 * Whether an input holds something that is no value of its kind. It counts as empty then, and must not empty what is
 * stored.
 */
export const isUnreadable = (input: HTMLInputElement | null | undefined) =>
  input?.validity?.badInput === true || input?.validity?.customError === true;

/** What was typed and is no value, and why. */
export type Unread = { text: string; problem: string };

/**
 * An input as the carrier. As with a native one, something that cannot be read makes it empty and invalid. `put` tells
 * React and the form about a value like an entry by hand.
 */
export function useCarrier(
  carrier: RefObject<HTMLInputElement | null>,
  {
    ref,
    shown,
    value,
    defaultValue,
    hasScript,
  }: {
    ref: Ref<HTMLInputElement> | undefined;
    shown: RefObject<HTMLElement | null>;
    value: string | undefined;
    defaultValue: string | undefined;
    hasScript: boolean;
  },
) {
  const drawn = useDrawn(carrier);
  const current = value ?? drawn ?? defaultValue ?? "";
  const [entered, setEntered] = useState<(Unread & { before: string }) | null>(
    null,
  );
  const [isRefused, setRefused] = useState(false);
  // A value that came from elsewhere takes its place.
  const unread = current === "" ? entered : null;
  const problem = unread?.problem ?? "";

  useImperativeHandle(ref, () => carrier.current!, [carrier]);
  useShownFocus(carrier, shown, hasScript);
  useLayoutEffect(
    () => carrier.current!.setCustomValidity(problem),
    [carrier, problem],
  );
  useEffect(() => {
    const onReset = ({ target }: Event) => {
      if (target !== carrier.current!.form) return;
      setEntered(null);
      setRefused(false);
    };
    document.addEventListener("reset", onReset);
    return () => document.removeEventListener("reset", onReset);
  }, [carrier]);

  /** With `refused` the value has to be empty. */
  function put(next: string, refused: Unread | null = null) {
    const input = carrier.current!;
    setEntered(
      refused && { ...refused, before: unread?.before ?? input.value },
    );
    // Before the events, whose listeners ask for it.
    input.setCustomValidity(refused?.problem ?? "");
    if (input.value === next) return;
    // Past the property that React has put on the element, by which it would take the value for its own.
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, next);
    for (const type of ["input", "change"]) {
      input.dispatchEvent(new Event(type, { bubbles: true }));
    }
  }
  return {
    current,
    unread,
    /** The form was not sent because of it. */
    isRefused,
    put,
    /** Goes back to what was there before something that cannot be read. */
    takeBack: () => unread && put(unread.before),
    onInvalid(event: FormEvent<HTMLInputElement>) {
      setRefused(true);
      leadToFirst(event);
    },
  };
}
