"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import type { TurnstileKeysInfo } from "@/lib/bot-protection";
import { solveTurnstile, WidgetError } from "@/lib/bot-protection/widget";
import { Button } from "../button";
import { ConfirmSheet } from "../confirm-sheet";
import { copyText } from "../copy-link";
import { Field, Notice } from "../form";
import { flatList } from "../property";
import { refusedKeys, widgetProblem, type KeysAnswer } from "./keys-text";
import { useOwnDocument } from "./own-document";

export type EnteredKeys = { siteKey: string; secret: string; token: string };

/**
 * The keys of a widget of Cloudflare Turnstile, for a workspace or the instance. They are tried out in this browser
 * before the server keeps them. The secret goes to the server and is never shown again.
 */
export function TurnstileKeys({
  info: { keys, hostname, action },
  version,
  reach,
  loss,
  save,
  remove,
}: {
  info: TurnstileKeysInfo;
  version: string | null;
  /** What the hostname counts for. */
  reach: string;
  /** What follows when the keys are removed. */
  loss: string;
  save: (keys: EnteredKeys, version: string | null) => Promise<KeysAnswer>;
  remove: (version: string | null) => Promise<KeysAnswer>;
}) {
  const isReady = useOwnDocument();
  /** Also for the first ones once something is entered, so that nothing of it goes when somebody else adds some. */
  const [isReplacing, setReplacing] = useState(false);
  const [isAsked, setAsked] = useState(false);
  const [isSolving, setSolving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<KeysAnswer | null>(null);
  const [copied, setCopied] = useState("");
  const running = useRef<AbortController | null>(null);
  /** What the change is based on, undefined for what is shown. */
  const base = useRef<string | null>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const widget = useRef<HTMLDivElement>(null);
  useEffect(() => () => running.current?.abort(), []);

  async function run(
    work: (signal: AbortSignal) => Promise<KeysAnswer>,
  ): Promise<void> {
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    setMessage(null);
    const answer = await work(controller.signal).catch(() =>
      refusedKeys(NO_ANSWER),
    );
    if (controller.signal.aborted) return;
    running.current = null;
    setBusy(false);
    setMessage(answer);
    if (answer.version !== undefined) base.current = answer.version;
    if (answer.tone === "info") {
      base.current = undefined;
      setReplacing(false);
      // What had the focus goes.
      root.current?.focus();
    }
  }
  const versionNow = () =>
    base.current === undefined ? version : base.current;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const entered = new FormData(form);
    const textOf = (name: string) => String(entered.get(name)).trim();
    const siteKey = textOf("siteKey");
    const secret = textOf("secret");
    void run(async (signal) => {
      let token: string;
      try {
        token = await solveTurnstile({ siteKey, action }, widget.current!, {
          ...{ signal, onAsk: setSolving },
        });
      } catch (error) {
        const problem = error instanceof WidgetError ? error.problem : "failed";
        return widgetProblem(problem, hostname);
      }
      const answer = await save({ siteKey, secret, token }, versionNow());
      if (answer.tone === "info") form.reset();
      return answer;
    });
  }

  return (
    <div
      ref={root}
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-3 outline-none"
    >
      {keys && !isReplacing ? (
        <>
          <div className={flatList}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2 text-sm">
              <div className="flex min-w-0 flex-1 basis-64 flex-col">
                <span className="font-semibold">Schlüssel von Cloudflare</span>
                <span className="text-muted text-[0.8125rem] wrap-anywhere">
                  Websiteschlüssel {keys.siteKey}. Der geheime Schlüssel ist
                  gespeichert und wird nicht mehr angezeigt.
                </span>
              </div>
              <div className="flex flex-wrap gap-2 noscript:hidden">
                <Button
                  onClick={() => {
                    if (busy) return;
                    base.current = version;
                    setMessage(null);
                    setReplacing(true);
                  }}
                >
                  Ersetzen
                </Button>
                <Button
                  look="danger"
                  aria-busy={busy}
                  onClick={() => !busy && setAsked(true)}
                >
                  Entfernen
                </Button>
              </div>
            </div>
          </div>
          {keys.isTest && (
            <p className="bg-notice-soft rounded-box p-3 text-sm">
              Das sind Testschlüssel von Cloudflare. Sie prüfen niemanden und
              halten keine Bots auf. Ersetze sie, bevor es ernst wird.
            </p>
          )}
        </>
      ) : (
        <form
          onSubmit={submit}
          onInput={() => {
            if (!isReplacing) base.current = version;
            setReplacing(true);
          }}
          className="flex flex-col gap-3"
        >
          <ol className="text-muted flex list-decimal flex-col gap-1 pl-5 text-sm">
            <li>Lege bei Cloudflare unter „Turnstile“ ein Widget an.</li>
            <li>
              Trage dort als Hostname{" "}
              <b className="text-fg font-semibold wrap-anywhere">{hostname}</b>{" "}
              ein. {reach}
              <span className="mt-1 mb-1 flex flex-wrap items-center gap-2 noscript:hidden">
                <Button
                  icon="copy"
                  onClick={async () =>
                    setCopied((await copyText(hostname, "Kopiert.")).text)
                  }
                >
                  Hostname kopieren
                </Button>
                <span role="status">{copied}</span>
              </span>
            </li>
            <li>Füge beide Schlüssel des Widgets hier ein.</li>
          </ol>
          <Field
            label="Websiteschlüssel"
            name="siteKey"
            required
            readOnly={!isReady || busy}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
          <Field
            label="Geheimer Schlüssel"
            name="secret"
            type="password"
            required
            readOnly={!isReady || busy}
            autoComplete="off"
          />
          <div className="noscript:hidden">
            <p role="status" className="text-sm">
              {isSolving
                ? "Bitte bestätige noch kurz, dass du kein Bot bist."
                : ""}
            </p>
            <div
              ref={widget}
              tabIndex={-1}
              role={isSolving ? "group" : undefined}
              aria-label={isSolving ? "Prüfung von Cloudflare" : undefined}
              className={`w-full overflow-x-auto outline-none ${isSolving ? "py-3" : ""}`}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                look="primary"
                disabled={!isReady}
                aria-busy={busy}
                aria-disabled={busy || undefined}
              >
                {busy ? "Wird geprüft …" : "Prüfen und speichern"}
              </Button>
              {keys && (
                <Button
                  onClick={() => {
                    running.current?.abort();
                    running.current = null;
                    base.current = undefined;
                    setBusy(false);
                    setMessage(null);
                    setReplacing(false);
                    root.current?.focus();
                  }}
                >
                  Abbrechen
                </Button>
              )}
            </div>
          </div>
          <p className="hidden text-sm noscript:block">
            Zum Hinterlegen der Schlüssel braucht der Browser JavaScript.
          </p>
        </form>
      )}
      {message && <Notice tone={message.tone}>{message.message}</Notice>}
      {isAsked && (
        <ConfirmSheet
          title="Schlüssel entfernen?"
          confirm="Entfernen"
          onClose={() => setAsked(false)}
          onConfirm={() => {
            setAsked(false);
            void run(() => remove(versionNow()));
          }}
        >
          {loss} Wer Cloudflare Turnstile wieder nutzen will, braucht beide
          Schlüssel noch einmal.
        </ConfirmSheet>
      )}
    </div>
  );
}
