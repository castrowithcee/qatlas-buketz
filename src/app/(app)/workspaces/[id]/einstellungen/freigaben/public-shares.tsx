"use client";

import { useRef, useState } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { Button, buttonClass } from "@/app/_ui/button";
import { SwitchMark } from "@/app/_ui/choice";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { Notice } from "@/app/_ui/form";
import {
  allowPublicSharesAction,
  endPublicShareAction,
} from "@/app/_ui/public-share-actions";
import type { ListedPublicShare } from "@/lib/shares";

const day = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeZone: "UTC",
});

type Asked =
  | { what: "off" }
  | { what: "on"; shares: number }
  | { what: "end"; share: ListedPublicShare };

/** Everything public in the workspace and the switch that lets all of it rest. */
export function PublicShares({
  workspaceId,
  allowed,
  version,
  shares,
}: {
  workspaceId: string;
  allowed: boolean;
  version: number;
  shares: ListedPublicShare[];
}) {
  const [asked, setAsked] = useState<Asked>();
  const [message, setMessage] = useState<{
    tone: "info" | "error";
    text: string;
  }>();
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
      const result = await allowPublicSharesAction({
        workspaceId,
        allowed: next,
        version,
        confirmed,
      });
      if (result.status === "confirmation_required") {
        setAsked({ what: "on", shares: result.shares });
      } else if (result.status === "refused") {
        setMessage({ tone: "error", text: result.message });
      } else {
        setMessage({
          tone: "info",
          text: next
            ? "Öffentliche Freigaben sind wieder erlaubt."
            : "Öffentliche Freigaben sind abgeschaltet.",
        });
      }
    });

  const end = (share: ListedPublicShare) =>
    run(async () => {
      const { tone, message } = await endPublicShareAction({
        target: { kind: share.target.kind, id: share.target.id },
        shareId: share.id,
        version: share.version,
      });
      setMessage({ tone, text: message });
      // Its row is gone with the button that had the focus.
      notice.current?.focus();
    });

  return (
    <div className="flex flex-col gap-4 text-sm">
      <button
        type="button"
        role="switch"
        aria-checked={allowed}
        aria-busy={busy}
        onClick={() => {
          if (allowed) setAsked({ what: "off" });
          // Without links there is no number to name.
          else if (shares.length === 0) setAsked({ what: "on", shares: 0 });
          else void allow(true, null);
        }}
        className="rounded-control flex min-h-11 items-center justify-between gap-3 text-left"
      >
        Öffentliche Freigaben erlauben
        <SwitchMark on={allowed} />
      </button>
      <p className="text-muted">
        {allowed
          ? "Seiten und Teamspaces lassen sich über einen Link ohne Konto lesbar machen."
          : "Abgeschaltet. Kein Link öffnet etwas, die Freigaben ruhen."}
      </p>
      <div ref={notice} tabIndex={-1} className="empty:hidden">
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
      </div>
      {shares.length === 0 ? (
        <p className="text-muted">Nichts ist öffentlich.</p>
      ) : (
        <ul
          aria-label="Öffentliche Inhalte"
          className="divide-line border-line rounded-box divide-y border"
        >
          {shares.map((share) => (
            <li
              key={share.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 p-3"
            >
              <span className="flex min-w-0 flex-1 basis-48 flex-col">
                <span className="font-semibold wrap-anywhere">
                  {share.target.title}
                </span>
                <span className="text-muted wrap-anywhere">
                  {share.target.kind === "teamspace"
                    ? "Ganzer Teamspace"
                    : `Seite in ${share.place.name}`}
                  , seit {day.format(new Date(share.createdOn))}
                </span>
                <span className="text-muted">
                  Suchmaschinen: {share.searchable ? "ja" : "nein"}
                </span>
              </span>
              <span className="flex flex-wrap gap-2">
                {allowed && (
                  <a
                    href={share.path}
                    target="_blank"
                    rel="noreferrer"
                    className={buttonClass()}
                  >
                    Link öffnen
                    <span className="sr-only">: {share.target.title}</span>
                  </a>
                )}
                <Button onClick={() => setAsked({ what: "end", share })}>
                  Beenden
                  <span className="sr-only">: {share.target.title}</span>
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {asked && (
        <ConfirmSheet
          title={
            asked.what === "off"
              ? "Öffentliche Freigaben abschalten?"
              : asked.what === "on"
                ? "Öffentliche Freigaben wieder erlauben?"
                : "Freigabe beenden?"
          }
          confirm={
            asked.what === "off"
              ? "Abschalten"
              : asked.what === "on"
                ? "Erlauben"
                : "Freigabe beenden"
          }
          onClose={() => setAsked(undefined)}
          onConfirm={() => {
            setAsked(undefined);
            if (asked.what === "end") void end(asked.share);
            else if (asked.what === "off") void allow(false, null);
            else void allow(true, asked.shares || null);
          }}
        >
          {asked.what === "off"
            ? "Alle öffentlichen Links dieses Workspace sind sofort nicht mehr erreichbar."
            : asked.what === "end"
              ? `Der Link zu „${asked.share.target.title}“ ist sofort ungültig.`
              : asked.shares === 0
                ? "Seiten und Teamspaces lassen sich dann wieder veröffentlichen."
                : asked.shares === 1
                  ? "1 öffentlicher Link ist dann sofort wieder erreichbar."
                  : `${asked.shares} öffentliche Links sind dann sofort wieder erreichbar.`}
        </ConfirmSheet>
      )}
    </div>
  );
}
