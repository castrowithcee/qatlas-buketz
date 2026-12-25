import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { flushSync } from "react-dom";
import { waitText } from "@/lib/rate-limit/wait";
import { Button } from "../button";
import { Notice } from "../form";
import { SecretOnce } from "../secret-once";
import type { EditLink, OwnEntries, OwnEntry } from "./answers";
import { EntryForm } from "./entry-form";
import { INPUTS } from "./form-parts";
import { OwnEntryForm } from "./own-entry-form";

const moment = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "long",
  timeStyle: "short",
});

export const LINK_GONE =
  "Dieser Link gilt nicht oder nicht mehr. Damit lassen sich keine Angaben ändern.";

type View =
  | { is: "form" | "loading" }
  /** What was sent, with the link that changes it. */
  | { is: "sent"; link: EditLink; text: string }
  | { is: "edit"; link: EditLink; entry: OwnEntry };

/**
 * A form for everybody, and the way back to what somebody has sent with it. The secret for that is in the memory of this
 * page alone and in the link that it shows.
 */
export function PublicEntryForm({
  own,
  arrived,
  onSent,
  ...form
}: Omit<ComponentProps<typeof EntryForm>, "onSent"> & {
  own: OwnEntries;
  /** A secret that the address has brought, in another object each time. */
  arrived: { secret: string } | null;
  /** Once an entry was added or changed. */
  onSent: () => void;
}) {
  const [view, setView] = useState<View>({ is: "form" });
  const [problem, setProblem] = useState<string | null>(null);
  /** The secret of a link that got no answer yet. */
  const [again, setAgain] = useState<string | null>(null);
  const [isBusy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const asked = useRef(0);
  const id = useId();

  /** Whether it was opened. Else the problem says why not. */
  const open = useCallback(
    async (secret: string) => {
      const mine = ++asked.current;
      setProblem(null);
      setAgain(null);
      setBusy(true);
      const answer = await own.read(secret).catch(() => null);
      // Another link has come meanwhile.
      if (mine !== asked.current) return true;
      setBusy(false);
      if (answer?.status === "ok") {
        const { entry } = answer;
        setView({ is: "edit", link: { secret, until: entry.until }, entry });
        return true;
      }
      if (answer?.status !== "gone") setAgain(secret);
      setProblem(
        !answer
          ? "Es kam keine Antwort. Prüfe deine Verbindung."
          : answer.status === "later"
            ? `Von deinem Internetanschluss kam gerade sehr viel. Warte ${waitText(answer.seconds)} und versuche es dann noch einmal.`
            : LINK_GONE,
      );
      return false;
    },
    [own],
  );

  useEffect(() => {
    if (!arrived) return;
    const { secret } = arrived;
    async function begin() {
      setView({ is: "loading" });
      box.current?.scrollIntoView?.({ block: "start" });
      if (!(await open(secret))) setView({ is: "form" });
    }
    void begin();
  }, [arrived, open]);

  const { title, fields, choices } = form;
  const back = (link: EditLink, text: string) => {
    setProblem(null);
    setView({ is: "sent", link, text });
  };
  return (
    <div ref={box} className="flex min-w-0 scroll-mt-20 flex-col gap-3">
      <p role="status" className="sr-only">
        {view.is === "sent" ? view.text : ""}
      </p>
      {problem && (
        <div className="flex flex-col items-start gap-2">
          <Notice tone="error">
            {problem}
            {view.is === "form" &&
              !again &&
              " Du kannst das Formular neu ausfüllen."}
          </Notice>
          {again && (
            <Button aria-busy={isBusy} onClick={() => void open(again)}>
              Erneut versuchen
            </Button>
          )}
        </div>
      )}
      {view.is === "form" && (
        <EntryForm
          {...form}
          onSent={(sent) => {
            onSent();
            if (sent) back(sent.editLink, sent.text);
          }}
        />
      )}
      {view.is === "loading" && (
        <p role="status" className="text-sm">
          Deine Angaben werden geladen …
        </p>
      )}
      {view.is === "sent" && (
        <section
          aria-labelledby={title ? `${id}title` : undefined}
          className="flex min-w-0 flex-col items-start gap-3"
        >
          {title && (
            <h2
              id={`${id}title`}
              className="text-base leading-6 font-semibold wrap-anywhere"
            >
              {title}
            </h2>
          )}
          <p className="text-sm wrap-anywhere whitespace-pre-line">
            {view.text}
          </p>
          <SecretOnce
            autoFocus
            secret={own.addressOf(view.link.secret)}
            copy="Link kopieren"
            testId="edit-link"
          >
            {`Mit diesem Link kannst du deine Angaben noch ändern, bis zum ${moment.format(new Date(view.link.until))} Uhr. Heb ihn dir auf: Er wird nicht verschickt und später nicht noch einmal gezeigt. Wer ihn hat, sieht und ändert deine Angaben.`}
          </SecretOnce>
          <div className="flex flex-wrap gap-2">
            <Button
              aria-busy={isBusy}
              onClick={() => {
                if (!isBusy) void open(view.link.secret);
              }}
            >
              Meine Angaben ändern
            </Button>
            <Button
              look="quiet"
              onClick={() => {
                flushSync(() => {
                  setProblem(null);
                  setView({ is: "form" });
                });
                box
                  .current!.querySelector<HTMLElement>(
                    `[data-form-field] ${INPUTS}`,
                  )
                  ?.focus();
              }}
            >
              Noch etwas eintragen
            </Button>
          </div>
        </section>
      )}
      {view.is === "edit" && (
        <OwnEntryForm
          {...{ title, fields, own }}
          entry={view.entry}
          secret={view.link.secret}
          find={choices}
          onSaved={() => {
            onSent();
            back(view.link, "Deine Änderungen sind gespeichert.");
          }}
          onCancel={() => back(view.link, "Es wurde nichts geändert.")}
        />
      )}
    </div>
  );
}
