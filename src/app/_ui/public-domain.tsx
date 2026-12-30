"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import type { PublicDomain } from "@/lib/shares";
import { Button } from "./button";
import { controlClass } from "./choice";
import { ConfirmSheet } from "./confirm-sheet";
import { copyText } from "./copy-link";
import { Notice } from "./form";
import {
  checkDomainAction,
  loadDomainAction,
  removeDomainAction,
  setDomainAction,
  type DomainAnswer,
} from "./public-domain-actions";
import { useFieldError } from "./field-error";

const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium" });
const MUTED = "text-muted wrap-anywhere";

/** Whether the pages can be read on the domain right now. */
export const isServed = (domain: PublicDomain | null | undefined) =>
  domain?.state === "verified" || domain?.state === "lost";

function stateText({ state, servedUntil }: PublicDomain) {
  switch (state) {
    case "pending":
      return "Wartet auf den Eintrag im DNS. Lege ihn bei deinem Anbieter an und lass ihn danach stehen.";
    case "verified":
      return "Die eigene Domain ist verbunden. Dort sind nur öffentliche Inhalte erreichbar, eine Anmeldung gibt es dort nicht.";
    case "lost":
      return `Der TXT-Eintrag fehlt. Die Domain wird noch bis ${day.format(new Date(servedUntil!))} ausgeliefert. Lege ihn wieder an.`;
    case "ended":
      return "Der TXT-Eintrag fehlte zu lange, die Auslieferung ist beendet. Lege ihn wieder an und prüfe erneut.";
  }
}

/** Entering, proving and removing the domain of a public teamspace. */
export function PublicDomainSettings({
  teamspaceId,
  domain,
  onChange,
  resting = false,
}: {
  teamspaceId: string;
  /** Undefined while it is not known. */
  domain: PublicDomain | null | undefined;
  onChange: (domain: PublicDomain | null) => void;
  /** While public shares are switched off, it is only named. */
  resting?: boolean;
}) {
  const id = useId();
  const [message, setMessage] = useState<DomainAnswer>();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [entered, setEntered] = useState("");
  const needed = useFieldError({ "aria-describedby": `${id}-note` });
  const [asked, setAsked] = useState<{
    title: string;
    confirm: string;
    text: string;
    run: () => void;
  }>();
  const sending = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  /** Takes the focus once it is there: what was used is gone. */
  const focus = useRef<string>(null);

  useEffect(() => {
    const next =
      focus.current && box.current?.querySelector<HTMLElement>(focus.current);
    if (!next) return;
    focus.current = null;
    next.focus();
  }, [domain, message, editing]);

  async function run(work: () => Promise<DomainAnswer>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setMessage(undefined);
    const answer = await work().catch((): DomainAnswer => ({
      tone: "error",
      message: NO_ANSWER,
    }));
    sending.current = false;
    setBusy(false);
    if (answer.domain !== undefined) onChange(answer.domain);
    if (answer.message) setMessage(answer);
    return answer;
  }
  const load = useRef(() => run(() => loadDomainAction(teamspaceId)));
  useEffect(() => void load.current(), []);

  const save = (hostname: string) =>
    run(async () => {
      const answer = await setDomainAction({ teamspaceId, hostname });
      // Set here, so that no earlier state takes the focus.
      focus.current = answer.tone === "info" ? "[data-message]" : "input";
      if (answer.tone === "info") setEditing(false);
      return answer;
    });
  function submit(event: FormEvent) {
    event.preventDefault();
    const hostname = entered.trim();
    if (!domain || !isServed(domain) || hostname === domain.hostname) {
      return void save(hostname);
    }
    setAsked({
      title: "Domain ändern?",
      confirm: "Domain ändern",
      text: `Unter ${domain.hostname} ist dann sofort nichts mehr zu lesen. Die neue Domain muss erst bestätigt werden.`,
      run: () => void save(hostname),
    });
  }
  function remove(current: PublicDomain) {
    const act = () => {
      focus.current = "input";
      void run(() => removeDomainAction(teamspaceId));
    };
    if (!isServed(current)) return act();
    setAsked({
      title: "Domain entfernen?",
      confirm: "Domain entfernen",
      text: `Unter ${current.hostname} ist dann sofort nichts mehr zu lesen. Der Link unter der Adresse der Instanz bleibt.`,
      run: act,
    });
  }
  async function copy(text: string, done: string) {
    const { tone, text: message } = await copyText(text, done);
    setMessage({ tone, message });
  }

  if (resting) {
    return (
      domain && (
        <p className={MUTED}>
          Die eigene Domain {domain.hostname} ruht, solange öffentliche
          Freigaben abgeschaltet sind.
        </p>
      )
    );
  }

  const form = (domain === null || editing) && (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <label htmlFor={id} className="font-semibold">
        Eigene Domain
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={id}
          value={entered}
          onChange={(event) => setEntered(event.target.value)}
          placeholder="hilfe.firma.de"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required
          className={`${controlClass} flex-1 basis-40`}
          {...needed.control}
        />
        <Button type="submit" look="primary" aria-busy={busy}>
          {domain ? "Speichern" : "Eintragen"}
        </Button>
        {domain && (
          <Button
            onClick={() => {
              focus.current = "[data-edit]";
              setEditing(false);
            }}
          >
            Abbrechen
          </Button>
        )}
      </div>
      {needed.error}
    </form>
  );

  return (
    <div ref={box} className="flex min-w-0 flex-col gap-2">
      {domain && (
        <>
          <p className="font-semibold wrap-anywhere">
            Eigene Domain {domain.hostname}
          </p>
          <p className={MUTED}>{stateText(domain)}</p>
        </>
      )}
      {domain === null && (
        <p className={MUTED}>
          Mit eigener Domain erscheinen die Seiten unter eurer Adresse.
        </p>
      )}
      {domain !== undefined && (
        <p id={`${id}-note`} className={MUTED}>
          Die Domain selbst muss per A-, AAAA- oder CNAME-Eintrag auf den Server
          zeigen, das Zertifikat holt der Reverse Proxy des Betreibers.
        </p>
      )}
      {domain && domain.state !== "verified" && (
        <dl
          aria-label="TXT-Eintrag"
          className="bg-raise rounded-box flex flex-col gap-2 p-3"
        >
          {(
            [
              ["Name", domain.record.name, "Name kopiert."],
              ["Wert", domain.record.value, "Wert kopiert."],
            ] as const
          ).map(([label, value, done]) => (
            <div key={label} className="flex flex-wrap items-center gap-2">
              <dt className="w-12 font-semibold">{label}</dt>
              <dd className="min-w-0 flex-1 basis-40 break-all">{value}</dd>
              <dd>
                <Button
                  aria-label={`${label} des TXT-Eintrags kopieren`}
                  onClick={() => void copy(value, done)}
                >
                  Kopieren
                </Button>
              </dd>
            </div>
          ))}
        </dl>
      )}
      <div data-message tabIndex={-1} className="empty:hidden">
        {message && <Notice tone={message.tone}>{message.message}</Notice>}
      </div>
      {form}
      {domain && !editing && (
        <div className="flex flex-wrap gap-2">
          <Button
            aria-busy={busy}
            onClick={() => void run(() => checkDomainAction(teamspaceId))}
          >
            Jetzt prüfen
          </Button>
          <Button
            data-edit
            onClick={() => {
              setEntered(domain.hostname);
              focus.current = "input";
              setEditing(true);
            }}
          >
            Domain ändern
          </Button>
          <Button look="danger" onClick={() => remove(domain)}>
            Domain entfernen
          </Button>
        </div>
      )}
      {asked && (
        <ConfirmSheet
          title={asked.title}
          confirm={asked.confirm}
          onClose={() => setAsked(undefined)}
          onConfirm={() => {
            setAsked(undefined);
            asked.run();
          }}
        >
          {asked.text}
        </ConfirmSheet>
      )}
    </div>
  );
}
