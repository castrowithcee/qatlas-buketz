"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import type { AppPerson, FormField } from "@/lib/apps";
import { Button } from "../button";
import { Notice } from "../form";
import { unsentBelow, useSave } from "../use-save";
import type {
  Choices,
  EditLink,
  FormGuard,
  FormProof,
  SendAnswer,
  SendRefused,
} from "./answers";
import {
  EXPIRED,
  FormFields,
  FULL,
  KEPT,
  OFFLINE,
  TOO_LARGE,
  tooMany,
  Trap,
  useFormInputs,
  valuesOf,
  type FormRequest,
  type Texts,
} from "./form-parts";

/**
 * A form that adds an entry. It knows neither a session nor an address: whoever shows it says who fills it in, where
 * it is kept while unsent and how it is sent.
 */

/** A request whose outcome is not known. */
type Attempt = FormRequest | null;
type Message = { tone: "info" | "error"; text: string };

const NO_TEXTS: Texts = {};
const NO_NAMES: Record<string, string> = {};
const never = () => Promise.reject(new Error("Sent by the form itself"));

const CLOSED = "Dieses Formular lässt sich gerade nicht absenden.";
const REFUSAL = {
  closed: `${CLOSED} ${KEPT}`,
  refused: `Du darfst dieses Formular nicht absenden. ${KEPT} Kopiere sie, wenn du sie noch brauchst.`,
  gone: `Dieses Formular gibt es hier nicht mehr. ${KEPT} Kopiere sie, wenn du sie noch brauchst.`,
  later: `Gerade wurde nichts angenommen. ${KEPT} Prüfe deine Anmeldung und sende sie später erneut.`,
  full: `${FULL} ${KEPT} Versuche es morgen noch einmal.`,
  too_large: TOO_LARGE,
  expired: EXPIRED,
};
const BROKEN = `Die Verbindung ist abgebrochen. ${KEPT} „Erneut senden“ legt nichts doppelt an.`;
const EARLIER =
  "Angekommen und gespeichert ist deine erste Eingabe. Was du danach geändert hast, ist nicht gesendet.";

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
  /** Once an entry was added. With a link that changes it again it is up to the caller to show that and the text. */
  onSent?: (own?: { editLink: EditLink; text: string }) => void;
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
  /** State alone would be too late for the second click of a double one. */
  const running = useRef(false);
  const [isBusy, setBusy] = useState(false);
  const [isDone, setDone] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const id = useId();
  const isLocked = !send || closed;
  const inputs = useFormInputs(fields, draft.value, guard);
  const { box, trap, errors, isWaiting } = inputs;
  const done =
    thanks || (guard ? "Danke, wir haben deine Angaben." : "Gesendet.");

  function change(
    fieldId: string,
    texts: string[],
    named?: Record<string, string>,
  ) {
    if (running.current) return;
    if (named) names.edit({ ...names.value, ...named });
    const next = { ...draft.value };
    if (texts.length > 0) next[fieldId] = texts;
    else delete next[fieldId];
    draft.edit(next);
    inputs.changed(fieldId);
  }

  /** The answer, null without any. */
  async function answerOf({ values, key, proof }: FormRequest) {
    try {
      return await send!(values, key, proof);
    } catch {
      return null;
    }
  }

  function succeed(sentTexts: string, editLink?: EditLink) {
    attempt.discard();
    inputs.settle();
    // Something may have been entered since, while the form was shown again.
    const kept = unsentBelow(`${draftKey}field.all`)[0]?.value ?? NO_TEXTS;
    if (JSON.stringify(kept) === sentTexts) {
      draft.discard();
      names.discard();
    }
    setMessage(null);
    setDone(true);
    onSent?.(editLink && { editLink, text: done });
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
    if (!inputs.failAt(answer.fieldId)) {
      setMessage({ tone: "error", text: `${CLOSED} ${KEPT}` });
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (isLocked || running.current) return;
    if (!inputs.check()) return;
    running.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const values = valuesOf(fields, draft.value);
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
          const { editLink } = earlier;
          return onSent?.(editLink && { editLink, text: EARLIER });
        }
        // A refusal is stored under its key: that request added nothing and never will.
      }
      for (let isFirst = true; ; isFirst = false) {
        const request = pending ?? (await inputs.requestWith(values));
        if (!request) return setMessage({ tone: "error", text: OFFLINE });
        if ("status" in request) return refuse(request);
        attempt.edit(request);
        const answer = await answerOf(request);
        if (!answer) return setMessage({ tone: "error", text: BROKEN });
        if (answer.status === "sent") {
          return succeed(sentTexts, answer.editLink);
        }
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
                inputs.focusFirst();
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
          onFocus={
            isLocked
              ? undefined
              : () =>
                  inputs.prepare((status) =>
                    setMessage({
                      tone: "error",
                      text: status === "full" ? FULL : CLOSED,
                    }),
                  )
          }
          className="relative flex min-w-0 flex-col gap-3"
        >
          {guard && <Trap ref={trap} />}
          <FormFields
            {...{ fields, errors, account, isLocked }}
            texts={draft.value}
            names={names.value}
            find={choices}
            onChange={change}
          />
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
            <div className={guard ? "noscript:hidden" : ""}>
              {guard?.Room && <guard.Room />}
              <div className="flex flex-wrap gap-2">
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
            </div>
          )}
        </form>
      )}
    </section>
  );
}
