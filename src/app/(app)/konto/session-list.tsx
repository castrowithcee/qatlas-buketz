"use client";

import { startTransition, useState } from "react";
import { Button } from "@/app/_ui/button";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { SettingsList, SettingsRow } from "@/app/_ui/settings-list";
import { SignOutButton } from "@/app/_ui/sign-out-button";
import { endSessionsAction, type AccountState } from "./actions";

export type SessionRow = {
  id: string;
  device: string;
  since: string;
  used: string;
  current: boolean;
};

export function SessionList({
  accountId,
  sessions,
}: {
  accountId: string;
  sessions: SessionRow[];
}) {
  // Above the list: a row is gone after its action.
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
      <SettingsList label="Sitzungen">
        {sessions.map((session) => (
          <SettingsRow
            key={session.id}
            icon={<Icon name="monitor" />}
            title={`${session.device}${session.current ? " (dieses Gerät)" : ""}`}
            action={
              !session.current && (
                <span className="noscript:hidden">
                  <Button
                    label={`Beenden: ${session.device}, angemeldet ${session.since}`}
                    onClick={() => setAsked(session)}
                  >
                    Beenden
                  </Button>
                </span>
              )
            }
          >
            <span>{`Angemeldet ${session.since} · Zuletzt genutzt ${session.used}`}</span>
          </SettingsRow>
        ))}
      </SettingsList>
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
