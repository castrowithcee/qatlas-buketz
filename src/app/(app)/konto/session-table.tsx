"use client";

import { startTransition, useState } from "react";
import { Button } from "@/app/_ui/button";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { DataTable } from "@/app/_ui/data-table";
import { Notice } from "@/app/_ui/form";
import { Menu } from "@/app/_ui/menu";
import { SignOutButton } from "@/app/_ui/sign-out-button";
import { endSessionsAction, type AccountState } from "./actions";

export type SessionRow = {
  id: string;
  device: string;
  since: string;
  used: string;
  current: boolean;
};

export function SessionTable({
  accountId,
  sessions,
}: {
  accountId: string;
  sessions: SessionRow[];
}) {
  // Above the table: a row is gone after its action.
  const [notice, setNotice] = useState<AccountState>(null);
  const [asked, setAsked] = useState<SessionRow | "others" | null>(null);

  function end() {
    const id = asked === "others" ? undefined : asked!.id;
    setAsked(null);
    setNotice(null);
    startTransition(async () => setNotice(await endSessionsAction(id)));
  }

  return (
    <>
      {notice && <Notice tone={notice.tone}>{notice.message}</Notice>}
      <DataTable
        label="Sitzungen"
        head={{ title: "Gerät" }}
        rows={sessions}
        name={({ device, current }) =>
          `${device}${current ? " (dieses Gerät)" : ""}`
        }
        subline={({ since, used }) =>
          `Angemeldet ${since} · Zuletzt genutzt ${used}`
        }
        columns={[
          { key: "since", title: "Angemeldet", render: ({ since }) => since },
          { key: "used", title: "Zuletzt genutzt", render: ({ used }) => used },
        ]}
        menu={(session) =>
          !session.current && (
            <span className="noscript:hidden">
              <Menu
                look="quiet"
                label={`Aktionen für ${session.device}, angemeldet ${session.since}`}
                items={[{ id: "end", label: "Beenden…", danger: true }]}
                onSelect={() => setAsked(session)}
              />
            </span>
          )
        }
      />
      <div className="flex flex-wrap gap-2 noscript:hidden">
        <SignOutButton accountId={accountId} />
        {sessions.length > 1 && (
          <Button look="danger" onClick={() => setAsked("others")}>
            Alle anderen beenden
          </Button>
        )}
      </div>
      {asked && (
        <ConfirmSheet
          title={
            asked === "others" ? "Alle anderen beenden" : "Sitzung beenden"
          }
          confirm="Jetzt beenden"
          onClose={() => setAsked(null)}
          onConfirm={end}
        >
          {asked === "others"
            ? "Alle Geräte außer diesem werden abgemeldet."
            : `${asked.device} wird abgemeldet.`}{" "}
          Dort noch nicht Gespeichertes geht verloren.
        </ConfirmSheet>
      )}
    </>
  );
}
