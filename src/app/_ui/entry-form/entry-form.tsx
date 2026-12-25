"use client";

import { useId, useRef, useState, type FormEvent, type Ref } from "react";
import { flushSync } from "react-dom";
import type { AppPerson, FormField } from "@/lib/apps";
import { TRAP_FIELD } from "@/lib/bot-protection/challenge";
import { waitText } from "@/lib/rate-limit/wait";
import { Button } from "../button";
import { FieldInput } from "../field-input";
import { readFieldValue } from "../field-value";
import { Notice } from "../form";
import { unsentBelow, useSave } from "../use-save";
import { valueReason } from "../value-reason";
import type {
  Choices,
  FormGuard,
  FormProof,
  SendAnswer,
  SendRefused,
} from "./answers";
import { LinkField } from "./link-field";

/**
 * A form that adds an entry. It knows neither a session nor an address: whoever shows it says who fills it in, where
 * it is kept while unsent and how it is sent.
 */

type Texts = Record<string, string[]>;
type Request = {
  key: string;
  values: Record<string, unknown>;
  proof?: FormProof;
};
/** A request whose outcome is not known. */
type Attempt = Request | null;
type Message = { tone: "info" | "error"; text: string };

const NO_TEXTS: Texts = {};
const NO_NAMES: Record<string, string> = {};
const never = () => Promise.reject(new Error("Sent by the form itself"));

const CLOSED = "Dieses Formular lässt sich gerade nicht absenden.";
const FULL = "Heute nimmt dieses Formular nichts mehr an.";
const KEPT = "Deine Eingaben stehen noch hier.";
const REFUSAL = {
  closed: `${CLOSED} ${KEPT}`,
  refused: `Du darfst dieses Formular nicht absenden. ${KEPT} Kopiere sie, wenn du sie noch brauchst.`,
  gone: `Dieses Formular gibt es hier nicht mehr. ${KEPT} Kopiere sie, wenn du sie noch brauchst.`,
  later: `Gerade wurde nichts angenommen. ${KEPT} Prüfe deine Anmeldung und sende sie später erneut.`,
  full: `${FULL} ${KEPT} Versuche es morgen noch einmal.`,
  too_large: `Deine Eingaben sind zusammen zu lang. ${KEPT} Kürze sie und sende sie noch einmal.`,
  expired: `Das hat gerade nicht geklappt. ${KEPT} Sende sie noch einmal.`,
};
const tooMany = (seconds: number) =>
  `Von deinem Internetanschluss kam gerade sehr viel. ${KEPT} Warte ${waitText(seconds)} und sende sie dann noch einmal.`;
const OFFLINE = `Es gibt gerade keine Verbindung. ${KEPT} Sende sie noch einmal, sobald du wieder online bist.`;
const BROKEN = `Die Verbindung ist abgebrochen. ${KEPT} „Erneut senden“ legt nichts doppelt an.`;
const FIELDS = ":is(input, select, textarea, button)";
/** Before a wait is told. Those who see the button learn it there. */
const WAIT_MS = 1_000;
const EARLIER =
  "Angekommen und gespeichert ist deine erste Eingabe. Was du danach geändert hast, ist nicht gesendet.";

/** Unlike crypto.randomUUID it is there without HTTPS as well. */
const newKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/** An input that programs fill in and that nobody sees, reaches with the keys or is read. */
const Trap = ({ ref }: { ref: Ref<HTMLInputElement> }) => (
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

export function EntryForm({
  title,
  thanks,
  fields,
  account,
  draftKey,
  send,
  guard,
  choices,
  closed = false,
  lockedNote,
  onSent,
}: {
  title?: string;
  thanks?: string;
  fields: FormField[];
  account: AppPerson | null;
  /** Below it what is not sent yet is kept, also across a reload. It begins with the account. */
  draftKey: string;
  /** Without it the form is only shown. The same key with the same values adds at most one entry. */
  send?: (
    values: Record<string, unknown>,
    key: string,
    proof?: FormProof,
  ) => Promise<SendAnswer>;
  /** For whoever has no account. Each request then needs its proof. */
  guard?: FormGuard;
  choices?: (fieldId: string, q: string) => Promise<Choices | null>;
  /** Nobody can send it right now. */
  closed?: boolean;
  /** Why it cannot be sent here. */
  lockedNote?: string;
  /** Once an entry was added. */
  onSent?: () => void;
}) {
  const save = { version: 0, send: never };
  const draft = useSave<Texts>({
    ...save,
    key: `${draftKey}field.all`,
    value: NO_TEXTS,
  });
  const attempt = useSave<Attempt>({
    ...save,
    key: `${draftKey}attempt`,
    value: null,
  });
  const names = useSave<Record<string, string>>({
    ...save,
    key: `${draftKey}names`,
    value: NO_NAMES,
  });
  const box = useRef<HTMLFormElement>(null);
  const trap = useRef<HTMLInputElement>(null);
  const hasBegun = useRef(false);
  /** State alone would be too late for the second click of a double one. */
  const running = useRef(false);
  const [isBusy, setBusy] = useState(false);
  const [isWaiting, setWaiting] = useState(false);
  const [isDone, setDone] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message | null>(null);
  const id = useId();
  const isLocked = !send || closed;

  function change(fieldId: string, texts: string[]) {
    if (running.current) return;
    const next = { ...draft.value };
    if (texts.length > 0) next[fieldId] = texts;
    else delete next[fieldId];
    draft.edit(next);
    if (errors[fieldId]) {
      setErrors(
        Object.fromEntries(
          Object.entries(errors).filter(([key]) => key !== fieldId),
        ),
      );
    }
  }

  const textsOf = (fieldId: string) => draft.value[fieldId] ?? [];

  /** The values to send, in the order of the form. What is empty is left to the table. */
  function valuesOf() {
    const values: Record<string, unknown> = {};
    for (const { fieldId, type } of fields) {
      const texts = textsOf(fieldId);
      if (texts.length === 0) continue;
      // A link is a list, also one that takes a single entry.
      values[fieldId] = type === "link" ? texts : readFieldValue(type, texts);
    }
    return values;
  }

  function fail(found: Record<string, string>) {
    setErrors(found);
    const first = fields.find(({ fieldId }) => found[fieldId]);
    if (!first) return;
    box.current
      ?.querySelector<HTMLElement>(
        `[data-form-field="${first.fieldId}"] ${FIELDS}`,
      )
      ?.focus();
  }

  function check() {
    const found: Record<string, string> = {};
    for (const { fieldId, type, required } of fields) {
      const input = box.current?.querySelector<HTMLInputElement>(
        `[data-form-field="${fieldId}"] input`,
      );
      // The browser tells an empty value for what it cannot read.
      if (input?.validity?.badInput || input?.validity?.typeMismatch) {
        found[fieldId] = valueReason(type, ["?"]);
      } else if (required && textsOf(fieldId).join("").trim() === "") {
        found[fieldId] = valueReason(type);
      }
    }
    return found;
  }

  /** The answer, null without any. */
  async function answerOf({ values, key, proof }: Request) {
    try {
      return await send!(values, key, proof);
    } catch {
      return null;
    }
  }

  /** So that nobody waits at the end, or fills in what is not taken today. */
  function prepare() {
    if (!guard || hasBegun.current) return;
    hasBegun.current = true;
    guard.get().then(
      ({ status }) => {
        if (status === "closed" || status === "full") {
          setMessage({
            tone: "error",
            text: status === "full" ? FULL : CLOSED,
          });
        }
      },
      () => {},
    );
  }

  /** Null when there is no answer to what it needs. */
  async function requestWith(
    values: Record<string, unknown>,
  ): Promise<Request | SendRefused | null> {
    const key = newKey();
    if (!guard) return { key, values };
    const timer = setTimeout(() => setWaiting(true), WAIT_MS);
    try {
      const found = await guard.get();
      if (found.status !== "ready") return found;
      const { proof } = found;
      return { key, values, proof: { proof, trap: trap.current?.value ?? "" } };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      setWaiting(false);
    }
  }

  function succeed(sentTexts: string) {
    attempt.discard();
    guard?.drop();
    hasBegun.current = false;
    // Something may have been entered since, while the form was shown again.
    const kept = unsentBelow(`${draftKey}field.all`)[0]?.value ?? NO_TEXTS;
    if (JSON.stringify(kept) === sentTexts) {
      draft.discard();
      names.discard();
    }
    setErrors({});
    setMessage(null);
    setDone(true);
    onSent?.();
  }

  function refuse(answer: SendRefused) {
    if (answer.status !== "invalid") {
      const text =
        answer.status === "later" && answer.seconds
          ? tooMany(answer.seconds)
          : REFUSAL[answer.status];
      setMessage({ tone: "error", text });
      return;
    }
    const field = fields.find(({ fieldId }) => fieldId === answer.fieldId);
    if (!field) {
      setMessage({ tone: "error", text: `${CLOSED} ${KEPT}` });
      return;
    }
    fail({
      [field.fieldId]: valueReason(field.type, textsOf(field.fieldId)),
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (isLocked || running.current) return;
    const found = check();
    if (Object.keys(found).length > 0) return fail(found);
    running.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const values = valuesOf();
      const sentTexts = JSON.stringify(draft.value);
      let pending = attempt.value;
      // Other values than the unanswered ones: that request is settled first, so that nothing is added twice.
      // shortcut: a key is only kept as long as the server keeps it, a later repetition adds another entry.
      if (
        pending &&
        JSON.stringify(pending.values) !== JSON.stringify(values)
      ) {
        const earlier = await answerOf(pending);
        if (!earlier) return setMessage({ tone: "error", text: BROKEN });
        if (earlier.status === "later") return refuse(earlier);
        attempt.discard();
        pending = null;
        if (earlier.status === "sent") {
          guard?.drop();
          setMessage({ tone: "info", text: EARLIER });
          onSent?.();
          return;
        }
        // A refusal is stored under its key: that request added nothing and never will.
      }
      for (let isFirst = true; ; isFirst = false) {
        const request: Awaited<ReturnType<typeof requestWith>> =
          pending ?? (await requestWith(values));
        if (!request) return setMessage({ tone: "error", text: OFFLINE });
        if ("status" in request) return refuse(request);
        attempt.edit(request);
        const answer = await answerOf(request);
        if (!answer) return setMessage({ tone: "error", text: BROKEN });
        if (answer.status === "sent") return succeed(sentTexts);
        // For now nothing was done, which says nothing about an earlier try with the same key.
        if (answer.status !== "later" || !pending) attempt.discard();
        if (answer.status !== "expired") return refuse(answer);
        guard?.drop();
        if (!isFirst) return refuse(answer);
        pending = null;
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const done =
    thanks || (guard ? "Danke, wir haben deine Angaben." : "Gesendet.");
  const note = closed ? CLOSED : !send ? lockedNote : undefined;
  const isUnanswered = attempt.value !== null && !isBusy;
  return (
    <section
      aria-labelledby={title ? `${id}title` : undefined}
      className="flex min-w-0 flex-col gap-3"
    >
      {title && (
        <h2
          id={`${id}title`}
          className="text-base leading-6 font-semibold wrap-anywhere"
        >
          {title}
        </h2>
      )}
      <p role="status" className="sr-only">
        {isDone
          ? done
          : isWaiting
            ? "Einen Moment bitte, gleich wird gesendet."
            : ""}
      </p>
      {isDone ? (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm wrap-anywhere whitespace-pre-line">{done}</p>
          {guard ? (
            <Button
              autoFocus
              onClick={() => {
                flushSync(() => setDone(false));
                box
                  .current!.querySelector<HTMLElement>(
                    `[data-form-field] ${FIELDS}`,
                  )
                  ?.focus();
              }}
            >
              Noch etwas eintragen
            </Button>
          ) : (
            <Button autoFocus onClick={() => setDone(false)}>
              Weiteren Eintrag erfassen
            </Button>
          )}
        </div>
      ) : (
        <form
          ref={box}
          noValidate
          onSubmit={submit}
          onFocus={isLocked ? undefined : prepare}
          className="relative flex min-w-0 flex-col gap-3"
        >
          {guard && <Trap ref={trap} />}
          <fieldset disabled={isLocked} className="flex min-w-0 flex-col gap-3">
            {fields.map((field) => {
              const { fieldId, type, name, required } = field;
              const error = errors[fieldId];
              const errorId = error ? `${id}${fieldId}` : undefined;
              const label = required ? `${name} (Pflicht)` : name;
              const texts = textsOf(fieldId);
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
                      chosen={texts.map((one) => ({
                        id: one,
                        name: names.value[one] ?? "Gewählter Eintrag",
                      }))}
                      find={
                        !isLocked && choices ? (q) => choices(fieldId, q) : null
                      }
                      onChange={(chosen) => {
                        names.edit({
                          ...names.value,
                          ...Object.fromEntries(
                            chosen.map((one) => [one.id, one.name]),
                          ),
                        });
                        change(
                          fieldId,
                          chosen.map((one) => one.id),
                        );
                      }}
                    />
                  ) : (
                    <FieldInput
                      type={type}
                      name={`field.${fieldId}`}
                      label={label}
                      required={required}
                      errorId={errorId}
                      value={
                        type === "multi_select" ? texts : (texts[0] ?? null)
                      }
                      options={field.options}
                      people={account ? [{ id: account.id, name: "Ich" }] : []}
                      rows={type === "long_text" ? 4 : 1}
                      onChange={(next) => change(fieldId, next)}
                    />
                  )}
                  {error && (
                    <p id={errorId} className="text-negative text-sm">
                      {error}
                    </p>
                  )}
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
          {note && <p className="text-muted text-sm">{note}</p>}
          {message ? (
            <Notice tone={message.tone}>{message.text}</Notice>
          ) : (
            isUnanswered &&
            !isLocked && (
              <Notice tone="error">{`Deine letzte Sendung ist nicht bestätigt. ${KEPT} „Erneut senden“ legt nichts doppelt an.`}</Notice>
            )
          )}
          {!isLocked && (
            <div
              className={`flex flex-wrap gap-2 ${guard ? "noscript:hidden" : ""}`}
            >
              <Button
                type="submit"
                look="primary"
                aria-disabled={isBusy || undefined}
                aria-busy={isBusy}
              >
                {isBusy
                  ? "Wird gesendet …"
                  : message?.text === EARLIER
                    ? "Als weiteren Eintrag senden"
                    : isUnanswered
                      ? "Erneut senden"
                      : "Absenden"}
              </Button>
              {message?.text === EARLIER && (
                <Button
                  onClick={() => {
                    draft.discard();
                    names.discard();
                    setMessage(null);
                  }}
                >
                  Eingaben verwerfen
                </Button>
              )}
            </div>
          )}
        </form>
      )}
    </section>
  );
}
