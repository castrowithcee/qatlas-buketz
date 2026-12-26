import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
} from "react";
import type { FormField } from "@/lib/apps";
import { Button } from "../button";
import { Notice } from "../form";
import type { ChangeAnswer, OwnEntries, OwnEntry } from "./answers";
import {
  EXPIRED,
  FormFields,
  KEPT,
  OFFLINE,
  TOO_LARGE,
  tooMany,
  Trap,
  useFormInputs,
  valuesOf,
  type FormRequest,
} from "./form-parts";
import { namesOf, rebase, textsOf, valueText, withChosen } from "./own-values";

const COPY = "Kopiere sie, wenn du sie noch brauchst.";
const CLOSED = "Gerade lassen sich deine Angaben nicht ändern.";
const FULL = "Heute nimmt dieses Formular keine Änderungen mehr an.";
const REFUSAL = {
  closed: `${CLOSED} ${KEPT}`,
  full: `${FULL} ${KEPT} Versuche es morgen noch einmal.`,
  refused: `Das wurde nicht angenommen. ${KEPT} ${COPY}`,
  gone: `Deine Angaben lassen sich über diesen Link nicht mehr ändern. ${KEPT} ${COPY}`,
  later: `Gerade wurde nichts angenommen. ${KEPT} Sende sie später erneut.`,
  too_large: TOO_LARGE,
  expired: EXPIRED,
};
const OTHER_FORM = `Das Formular fragt inzwischen etwas anderes ab. ${KEPT} Kopiere sie und öffne deinen Link noch einmal.`;
const BROKEN = `Die Verbindung ist abgebrochen. ${KEPT} Speichere sie noch einmal.`;
const OTHERS =
  "Deine Angaben wurden inzwischen geändert. Du siehst den jetzigen Stand mit deinen Eingaben. Gespeichert ist davon noch nichts.";
const AGAINST = `${OTHERS} Wo beides zusammentrifft, steht der jetzige Wert unter dem Feld.`;

/** The form with what somebody without an account has sent, to change that. Nothing of it is kept in the browser. */
export function OwnEntryForm({
  title,
  fields: asked,
  entry,
  own: { guard, change },
  secret,
  find,
  onSaved,
  onCancel,
}: {
  title?: string;
  fields: FormField[];
  /** As it was read. */
  entry: OwnEntry;
  own: Pick<OwnEntries, "guard" | "change">;
  secret: string;
  find?: ComponentProps<typeof FormFields>["find"];
  onSaved: () => void;
  onCancel: () => void;
}) {
  /** What the change is based on. */
  const [stored, setStored] = useState(entry);
  const [texts, setTexts] = useState(() => textsOf(entry.values));
  const [names, setNames] = useState(() => namesOf(entry.values));
  const [against, setAgainst] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [isBusy, setBusy] = useState(false);
  const running = useRef(false);
  /** The request whose outcome is not known. */
  const unanswered = useRef<(FormRequest & { state: string }) | null>(null);
  const section = useRef<HTMLElement>(null);
  const id = useId();
  const fields = withChosen(asked, stored.values);
  const inputs = useFormInputs(fields, texts, guard);
  const { box, trap, errors, isWaiting } = inputs;
  const isLocked = stored.closed;

  // It takes the place of what was looked at, or stands far below in a page that has just been opened.
  useEffect(() => section.current?.focus(), []);

  function edit(
    fieldId: string,
    next: string[],
    named?: Record<string, string>,
  ) {
    if (running.current) return;
    if (named) setNames({ ...names, ...named });
    setTexts({ ...texts, [fieldId]: next });
    inputs.changed(fieldId);
  }

  function refuse(answer: Exclude<ChangeAnswer, { status: "sent" }>) {
    if (answer.status === "conflict") {
      const { values } = answer.entry;
      const next = rebase(texts, stored.values, values);
      setStored(answer.entry);
      setTexts(next.texts);
      setNames({ ...names, ...namesOf(values) });
      setAgainst(next.against);
      setMessage(next.against.length > 0 ? AGAINST : OTHERS);
    } else if (answer.status === "invalid") {
      if (!inputs.failAt(answer.fieldId)) setMessage(OTHER_FORM);
    } else {
      setMessage(
        answer.status === "later" && answer.seconds
          ? tooMany(answer.seconds)
          : REFUSAL[answer.status],
      );
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (isLocked || running.current || !inputs.check()) return;
    running.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const values = valuesOf(fields, texts);
      const { state } = stored;
      // Whether another one has arrived shows in the state, so only the very same is repeated.
      const last = unanswered.current;
      let pending =
        last && JSON.stringify(last.values) === JSON.stringify(values)
          ? last
          : null;
      for (let isFirst = true; ; isFirst = false) {
        const made = pending ?? (await inputs.requestWith(values));
        if (!made) return setMessage(OFFLINE);
        if ("status" in made) return refuse(made);
        const request = pending ?? { ...made, state };
        unanswered.current = request;
        const answer = await change(
          secret,
          { state: request.state, values },
          request.key,
          request.proof!,
        ).catch(() => null);
        if (!answer) return setMessage(BROKEN);
        unanswered.current = null;
        if (answer.status === "sent") {
          inputs.settle();
          return onSaved();
        }
        if (answer.status !== "expired") return refuse(answer);
        guard.drop();
        if (!isFirst) return refuse(answer);
        pending = null;
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label={title ? undefined : "Deine Angaben"}
      aria-labelledby={title ? `${id}title` : undefined}
      className="flex min-w-0 scroll-mt-20 flex-col gap-3 outline-none"
    >
      {title && (
        <h2
          id={`${id}title`}
          className="text-base leading-6 font-semibold wrap-anywhere"
        >
          {title}
        </h2>
      )}
      <p className="text-muted text-sm">
        {isLocked ? CLOSED : "Das hast du eingetragen. Du kannst es ändern."}
      </p>
      <p role="status" className="sr-only">
        {isWaiting ? "Einen Moment bitte, gleich wird gespeichert." : ""}
      </p>
      <form
        ref={box}
        noValidate
        onSubmit={submit}
        onFocus={
          isLocked
            ? undefined
            : () =>
                inputs.prepare((status) =>
                  setMessage(status === "full" ? FULL : CLOSED),
                )
        }
        className="relative flex min-w-0 flex-col gap-3"
      >
        <Trap ref={trap} />
        <FormFields
          {...{ fields, texts, names, errors, isLocked }}
          account={null}
          find={
            find &&
            (async (fieldId, q) => {
              const found = await find(fieldId, q);
              if (!found) return null;
              // What the entry leads to is taken, but by nobody else. So whoever has removed it finds it again.
              const kept = [stored.values[fieldId] ?? []]
                .flat()
                .filter((one) => typeof one === "object")
                .filter(
                  (one) =>
                    (one.name ?? "")
                      .toLowerCase()
                      .includes(q.trim().toLowerCase()) &&
                    !found.data.some((other) => other.id === one.id),
                );
              return { ...found, data: [...kept, ...found.data] };
            })
          }
          onChange={edit}
          below={(field) =>
            against.includes(field.fieldId) && (
              <p className="text-sm wrap-anywhere">
                {`Jetzt gespeichert: ${valueText(field, stored.values)}`}
              </p>
            )
          }
        />
        {message && <Notice tone="error">{message}</Notice>}
        <div>
          {!isLocked && guard.Room && <guard.Room />}
          <div className="flex flex-wrap gap-2">
            {!isLocked && (
              <Button
                type="submit"
                look="primary"
                aria-disabled={isBusy || undefined}
                aria-busy={isBusy}
              >
                {isBusy ? "Wird gespeichert …" : "Änderungen speichern"}
              </Button>
            )}
            <Button
              onClick={() => {
                if (!running.current) onCancel();
              }}
            >
              {isLocked ? "Schließen" : "Abbrechen"}
            </Button>
          </div>
        </div>
      </form>
    </section>
  );
}
