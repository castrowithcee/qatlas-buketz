"use client";

import { useId, useRef, useState, type ReactNode, type Ref } from "react";
import type { AppPerson, FormField } from "@/lib/apps";
import { TRAP_FIELD } from "@/lib/bot-protection/challenge";
import { waitText } from "@/lib/rate-limit/wait";
import { FieldInput } from "../field-input";
import { readFieldValue } from "../field-value";
import { valueReason } from "../value-reason";
import type { Choices, FormGuard, FormProof, SendRefused } from "./answers";
import { LinkField } from "./link-field";

/** What a form that adds an entry and one that changes it have in common. */

/** What stands in the inputs, by field id. A link has the ids of its entries. */
export type Texts = Record<string, string[]>;
export type FormRequest = {
  key: string;
  values: Record<string, unknown>;
  proof?: FormProof;
};

export const FULL = "Heute nimmt dieses Formular nichts mehr an.";
export const KEPT = "Deine Eingaben stehen noch hier.";
export const TOO_LARGE = `Deine Eingaben sind zusammen zu lang. ${KEPT} Kürze sie und sende sie noch einmal.`;
export const EXPIRED = `Das hat gerade nicht geklappt. ${KEPT} Sende sie noch einmal.`;
export const tooMany = (seconds: number) =>
  `Von deinem Internetanschluss kam gerade sehr viel. ${KEPT} Warte ${waitText(seconds)} und sende sie dann noch einmal.`;
export const OFFLINE = `Es gibt gerade keine Verbindung. ${KEPT} Sende sie noch einmal, sobald du wieder online bist.`;
export const INPUTS = ":is(input, select, textarea, button)";
/** Before a wait is told. Those who see the button learn it there. */
const WAIT_MS = 1_000;

/** Unlike crypto.randomUUID it is there without HTTPS as well. */
const newKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/** The values to send, in the order of the form. What is empty is left out. */
export function valuesOf(fields: FormField[], all: Texts) {
  const values: Record<string, unknown> = {};
  for (const { fieldId, type } of fields) {
    const texts = all[fieldId] ?? [];
    if (texts.length === 0) continue;
    // A link is a list, also one that takes a single entry.
    values[fieldId] = type === "link" ? texts : readFieldValue(type, texts);
  }
  return values;
}

/** Checks what is filled in, leads to what is wrong and gets ready what goes along without an account. */
export function useFormInputs(
  fields: FormField[],
  texts: Texts,
  guard: FormGuard | undefined,
) {
  const box = useRef<HTMLFormElement>(null);
  const trap = useRef<HTMLInputElement>(null);
  const hasBegun = useRef(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isWaiting, setWaiting] = useState(false);

  const inputOf = <T extends HTMLElement>(
    fieldId: string | null,
    what: string,
  ) =>
    box.current?.querySelector<T>(
      `[data-form-field${fieldId === null ? "" : `="${fieldId}"`}] ${what}`,
    );
  function fail(found: Record<string, string>) {
    setErrors(found);
    const first = fields.find(({ fieldId }) => found[fieldId]);
    if (first) inputOf(first.fieldId, INPUTS)?.focus();
  }

  return {
    ...{ box, trap, errors, isWaiting, fail },
    /** Whether it can be sent. */
    check() {
      const found: Record<string, string> = {};
      for (const { fieldId, type, required } of fields) {
        const input = inputOf<HTMLInputElement>(fieldId, "input");
        // The browser tells an empty value for what it cannot read.
        if (input?.validity?.badInput || input?.validity?.typeMismatch) {
          found[fieldId] = valueReason(type, ["?"]);
        } else if (required && (texts[fieldId] ?? []).join("").trim() === "") {
          found[fieldId] = valueReason(type);
        }
      }
      if (Object.keys(found).length === 0) return true;
      fail(found);
      return false;
    },
    /** The field that the server has refused. False when the form has none like it. */
    failAt(fieldId: string) {
      const field = fields.find((one) => one.fieldId === fieldId);
      if (!field) return false;
      fail({ [fieldId]: valueReason(field.type, texts[fieldId]) });
      return true;
    },
    changed(fieldId: string) {
      if (!errors[fieldId]) return;
      setErrors(
        Object.fromEntries(
          Object.entries(errors).filter(([key]) => key !== fieldId),
        ),
      );
    },
    focusFirst: () => inputOf(null, INPUTS)?.focus(),
    /** So that nobody waits at the end, or fills in what is not taken now. */
    prepare(tell: (status: "closed" | "full") => void) {
      if (!guard || hasBegun.current) return;
      hasBegun.current = true;
      guard.get().then(
        ({ status }) => {
          if (status === "closed" || status === "full") tell(status);
        },
        () => {},
      );
    },
    /** With what the next one needs. Null when there is no answer to that. */
    async requestWith(
      values: Record<string, unknown>,
    ): Promise<FormRequest | SendRefused | null> {
      const key = newKey();
      if (!guard) return { key, values };
      const timer = setTimeout(() => setWaiting(true), WAIT_MS);
      try {
        const found = await guard.get();
        if (found.status !== "ready") return found;
        const { proof } = found;
        return {
          ...{ key, values },
          proof: { proof, trap: trap.current?.value ?? "" },
        };
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
        setWaiting(false);
      }
    },
    /** It was sent, and another one can follow. */
    settle() {
      guard?.drop();
      hasBegun.current = false;
      setErrors({});
    },
  };
}

/** An input that programs fill in and that nobody sees, reaches with the keys or is read. */
export const Trap = ({ ref }: { ref: Ref<HTMLInputElement> }) => (
  <div aria-hidden="true" className="sr-only">
    <label>
      Weitere Angaben
      <input
        ref={ref}
        type="text"
        name={TRAP_FIELD}
        tabIndex={-1}
        autoComplete="off"
      />
    </label>
  </div>
);

export function FormFields({
  fields,
  texts,
  names,
  errors,
  account,
  isLocked,
  find,
  onChange,
  below,
}: {
  fields: FormField[];
  texts: Texts;
  /** Of the entries that links lead to. */
  names: Record<string, string>;
  errors: Record<string, string>;
  account: AppPerson | null;
  isLocked: boolean;
  find?: (fieldId: string, q: string) => Promise<Choices | null>;
  /** named are the entries of a link by id. */
  onChange: (
    fieldId: string,
    texts: string[],
    named?: Record<string, string>,
  ) => void;
  /** What else is to be said at a field. */
  below?: (field: FormField) => ReactNode;
}) {
  const id = useId();
  return (
    <>
      <fieldset disabled={isLocked} className="flex min-w-0 flex-col gap-3">
        {fields.map((field) => {
          const { fieldId, type, name, required } = field;
          const error = errors[fieldId];
          const errorId = error ? `${id}${fieldId}` : undefined;
          const label = required ? `${name} (Pflicht)` : name;
          const chosen = texts[fieldId] ?? [];
          return (
            <div
              key={fieldId}
              data-form-field={fieldId}
              className="flex min-w-0 flex-col gap-1"
            >
              {type === "link" ? (
                <LinkField
                  {...{ label, name, errorId }}
                  multiple={field.multiple ?? false}
                  chosen={chosen.map((one) => ({
                    id: one,
                    name: names[one] ?? "Gewählter Eintrag",
                  }))}
                  find={!isLocked && find ? (q) => find(fieldId, q) : null}
                  onChange={(next) =>
                    onChange(
                      fieldId,
                      next.map((one) => one.id),
                      Object.fromEntries(next.map((one) => [one.id, one.name])),
                    )
                  }
                />
              ) : (
                <FieldInput
                  type={type}
                  name={`field.${fieldId}`}
                  label={label}
                  required={required}
                  errorId={errorId}
                  value={type === "multi_select" ? chosen : (chosen[0] ?? null)}
                  options={field.options}
                  people={account ? [{ id: account.id, name: "Ich" }] : []}
                  rows={type === "long_text" ? 4 : 1}
                  onChange={(next) => onChange(fieldId, next)}
                />
              )}
              {error && (
                <p id={errorId} className="text-negative text-sm">
                  {error}
                </p>
              )}
              {below?.(field)}
            </div>
          );
        })}
      </fieldset>
      {Object.keys(errors).length > 0 && (
        <p role="alert" className="sr-only">
          {Object.entries(errors)
            .map(
              ([fieldId, error]) =>
                `${fields.find((one) => one.fieldId === fieldId)?.name}: ${error}`,
            )
            .join(" ")}
        </p>
      )}
    </>
  );
}
