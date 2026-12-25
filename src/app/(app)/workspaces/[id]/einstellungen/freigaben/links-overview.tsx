"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { Button } from "@/app/_ui/button";
import { SwitchMark } from "@/app/_ui/choice";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { Notice } from "@/app/_ui/form";

type Message = { tone: "info" | "error"; text: string };
type Asked<Link> =
  { what: "off" } | { what: "on"; count: number } | { what: "end"; link: Link };

type Allowed =
  | { status: "changed" }
  /** Nothing changed. So many links would work again. */
  | { status: "confirmation_required"; count: number }
  | { status: "refused"; message: string };

/** Links of one kind in the workspace that work without an account, and the switch that lets all of them rest. */
export function LinksOverview<Link extends { id: string }>({
  title,
  allowed,
  links,
  texts,
  onAllow,
  onEnd,
  children: rowOf,
}: {
  title: string;
  allowed: boolean;
  links: Link[];
  texts: {
    switch: string;
    on: string;
    off: string;
    empty: string;
    list: string;
    /** After the switch. */
    isOn: string;
    isOff: string;
    /** Of the questions, each with what follows. */
    askOff: string;
    offFollows: string;
    askOn: string;
    onFollows: (count: number) => string;
    askEnd: string;
    end: string;
    endFollows: (link: Link) => string;
    nameOf: (link: Link) => string;
  };
  onAllow: (allowed: boolean, confirmed: number | null) => Promise<Allowed>;
  onEnd: (link: Link) => Promise<{ tone: Message["tone"]; message: string }>;
  /** What stands in the row of a link, and what can be done there besides ending it. */
  children: (link: Link) => { lines: ReactNode; action?: ReactNode };
}) {
  const id = useId();
  const [asked, setAsked] = useState<Asked<Link>>();
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const notice = useRef<HTMLDivElement>(null);

  async function run(work: () => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setMessage(undefined);
    await work().catch(() => setMessage({ tone: "error", text: NO_ANSWER }));
    sending.current = false;
    setBusy(false);
  }

  const allow = (next: boolean, confirmed: number | null) =>
    run(async () => {
      const result = await onAllow(next, confirmed);
      if (result.status === "confirmation_required") {
        setAsked({ what: "on", count: result.count });
      } else if (result.status === "refused") {
        setMessage({ tone: "error", text: result.message });
      } else {
        setMessage({ tone: "info", text: next ? texts.isOn : texts.isOff });
      }
    });

  const end = (link: Link) =>
    run(async () => {
      const { tone, message } = await onEnd(link);
      setMessage({ tone, text: message });
      // Its row is gone with the button that had the focus.
      notice.current?.focus();
    });

  const question =
    asked &&
    {
      off: { title: texts.askOff, confirm: "Abschalten" },
      on: { title: texts.askOn, confirm: "Erlauben" },
      end: { title: texts.askEnd, confirm: texts.end },
    }[asked.what];
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4 text-sm">
      <h2 id={id} className="text-base font-semibold">
        {title}
      </h2>
      <button
        type="button"
        role="switch"
        aria-checked={allowed}
        aria-busy={busy}
        onClick={() => {
          if (allowed) setAsked({ what: "off" });
          // Without links there is no number to name.
          else if (links.length === 0) setAsked({ what: "on", count: 0 });
          else void allow(true, null);
        }}
        className="rounded-control flex min-h-11 items-center justify-between gap-3 text-left"
      >
        {texts.switch}
        <SwitchMark on={allowed} />
      </button>
      <p className="text-muted">{allowed ? texts.on : texts.off}</p>
      <div ref={notice} tabIndex={-1} className="empty:hidden">
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
      </div>
      {links.length === 0 ? (
        <p className="text-muted">{texts.empty}</p>
      ) : (
        <ul
          aria-label={texts.list}
          className="divide-line border-line rounded-box divide-y border"
        >
          {links.map((link) => {
            const { lines, action } = rowOf(link);
            return (
              <li
                key={link.id}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 p-3"
              >
                <span className="flex min-w-0 flex-1 basis-48 flex-col">
                  {lines}
                </span>
                <span className="flex flex-wrap gap-2">
                  {action}
                  <Button onClick={() => setAsked({ what: "end", link })}>
                    Beenden
                    <span className="sr-only">: {texts.nameOf(link)}</span>
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {asked && question && (
        <ConfirmSheet
          {...question}
          onClose={() => setAsked(undefined)}
          onConfirm={() => {
            setAsked(undefined);
            if (asked.what === "end") void end(asked.link);
            else if (asked.what === "off") void allow(false, null);
            else void allow(true, asked.count || null);
          }}
        >
          {asked.what === "off"
            ? texts.offFollows
            : asked.what === "end"
              ? texts.endFollows(asked.link)
              : texts.onFollows(asked.count)}
        </ConfirmSheet>
      )}
    </section>
  );
}
