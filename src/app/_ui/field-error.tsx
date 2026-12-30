"use client";

import {
  useCallback,
  useId,
  useState,
  useSyncExternalStore,
  type AriaAttributes,
  type FormEvent,
  type FormEventHandler,
  type ReactNode,
} from "react";
import { leadToFirst } from "./carrier";

type Refusable = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** What is wrong with a field, in our words: those of the browser differ from one to the next. */
function problemOf(field: Refusable): string {
  const { validity, type } = field;
  const { min, max, step, minLength, maxLength } = field as HTMLInputElement;
  const number = (value: string) => Number(value).toLocaleString("de-DE");
  const count = (value: number) => value.toLocaleString("de-DE");
  if (validity.customError) return field.validationMessage;
  if (validity.valueMissing) {
    if (type === "checkbox") return "Bitte ankreuzen";
    if (type === "radio") return "Bitte wählen";
    return type === "file" ? "Bitte eine Datei wählen" : "Bitte ausfüllen";
  }
  if (validity.badInput && type === "number") return "Das ist keine Zahl";
  if (validity.typeMismatch && type === "email") {
    return "Das ist keine E-Mail-Adresse";
  }
  if (validity.typeMismatch && type === "url") {
    return "Das ist keine Internetadresse, zum Beispiel https://example.org";
  }
  if (validity.rangeUnderflow) return `Mindestens ${number(min)}`;
  if (validity.rangeOverflow) return `Höchstens ${number(max)}`;
  if (validity.stepMismatch) {
    return step === "" || step === "1"
      ? "Nur ganze Zahlen"
      : `Nur in Schritten von ${number(step)}`;
  }
  if (validity.tooShort) return `Mindestens ${count(minLength)} Zeichen`;
  if (validity.tooLong) return `Höchstens ${count(maxLength)} Zeichen`;
  return "Diese Angabe passt nicht";
}

/** The line below a field that says what is wrong with it. */
export function FieldError({
  id,
  className = "",
  children,
}: {
  id: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      id={id}
      role="alert"
      className={`text-negative text-[0.8125rem] ${className}`}
    >
      {children}
    </span>
  );
}

/**
 * Says what the browser refuses as text at the field, in place of its bubble. Without a script the browser does it.
 * `control` goes on the field, or on what is around a group of radio buttons, `error` below it and outside its label.
 */
export function useFieldError(
  {
    "aria-describedby": describedBy,
    "aria-invalid": isInvalid,
    onInvalid,
  }: Pick<AriaAttributes, "aria-describedby" | "aria-invalid"> & {
    onInvalid?: FormEventHandler<never>;
  } = {},
  className?: string,
) {
  const id = `${useId()}-error`;
  const [refused, setRefused] = useState<Refusable | null>(null);
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!refused) return () => {};
      const onReset = ({ target }: Event) => {
        if (target === refused.form) setRefused(null);
      };
      // Once it was right the refusal is over: a form that empties the field after sending is not to blame.
      const onEntry = () =>
        refused.validity.valid ? setRefused(null) : onChange();
      const listened = [
        ["input", onEntry],
        ["change", onEntry],
        ["reset", onReset],
      ] as const;
      // After React and not while the event is on its way down: drawing again before its onChange would put back the
      // old value of a field that React controls, and what was typed would be gone.
      for (const [type, listener] of listened) {
        document.addEventListener(type, listener);
      }
      return () => {
        for (const [type, listener] of listened) {
          document.removeEventListener(type, listener);
        }
      };
    },
    [refused],
  );
  const problem = useSyncExternalStore(
    subscribe,
    // One that was taken away with its sheet or panel is not the one that may follow.
    () =>
      refused?.isConnected && !refused.validity.valid
        ? problemOf(refused)
        : null,
    () => null,
  );
  return {
    control: {
      "aria-invalid": problem ? true : isInvalid,
      "aria-describedby":
        [describedBy, problem && id].filter(Boolean).join(" ") || undefined,
      onInvalid(event: FormEvent) {
        onInvalid?.(event as FormEvent<never>);
        leadToFirst(event);
        setRefused(event.target as Refusable);
      },
    },
    error: problem && (
      <FieldError id={id} className={className}>
        {problem}
      </FieldError>
    ),
  };
}
