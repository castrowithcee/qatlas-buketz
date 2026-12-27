"use client";

import { startTransition, useState } from "react";
import { Avatar } from "@/app/_ui/actor";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { Notice } from "@/app/_ui/form";
import { Menu } from "@/app/_ui/menu";
import { SettingsList, SettingsRow } from "@/app/_ui/settings-list";
import { revokeTokenAction, type RevokeTokenState } from "./actions";

export type TokenRow = {
  id: string;
  name: string;
  prefix: string;
  scope: string;
  /** Null without limits of its own. */
  limits: string | null;
  created: string;
  used: string;
  /** When, null for one that works. */
  revoked: string | null;
};

export function TokenTable({ tokens }: { tokens: TokenRow[] }) {
  // Above the list: the row moves with its action.
  const [notice, setNotice] = useState<RevokeTokenState>(null);
  const [asked, setAsked] = useState<TokenRow | null>(null);
  const active = tokens.filter(({ revoked }) => !revoked);
  const revoked = tokens.filter(({ revoked }) => revoked);

  function revoke({ id }: TokenRow) {
    setAsked(null);
    setNotice(null);
    startTransition(async () => setNotice(await revokeTokenAction(id)));
  }

  const row = (token: TokenRow) => (
    <SettingsRow
      key={token.id}
      icon={<Avatar name={token.name} agent />}
      title={token.name}
      action={
        !token.revoked && (
          <span className="noscript:hidden">
            <Menu
              look="quiet"
              label={`Aktionen für ${token.name}`}
              items={[{ id: "revoke", label: "Widerrufen…", danger: true }]}
              onSelect={() => setAsked(token)}
            />
          </span>
        )
      }
    >
      <span>{token.scope}</span>
      {token.limits && <span>{token.limits}</span>}
      <span>
        {`Zuletzt genutzt: ${token.used} · Erzeugt: ${token.created} · Beginnt mit `}
        <code>{token.prefix}</code>
      </span>
      {token.revoked && <span>{`Widerrufen ${token.revoked}`}</span>}
    </SettingsRow>
  );

  return (
    <div className="flex flex-col gap-3">
      {notice && <Notice tone={notice.tone}>{notice.message}</Notice>}
      {tokens.length === 0 && (
        <p className="text-muted text-sm">Noch keine Tokens.</p>
      )}
      {active.length > 0 && (
        <SettingsList label="API-Tokens">{active.map(row)}</SettingsList>
      )}
      {revoked.length > 0 && (
        <>
          <h2 className="text-base font-semibold">Widerrufen</h2>
          <SettingsList label="Widerrufene Tokens">
            {revoked.map(row)}
          </SettingsList>
        </>
      )}
      {asked && (
        <ConfirmSheet
          title="Token widerrufen"
          confirm="Jetzt widerrufen"
          onClose={() => setAsked(null)}
          onConfirm={() => revoke(asked)}
        >
          Wer „{asked.name}“ nutzt, verliert sofort den Zugang zur API. Das
          lässt sich nicht rückgängig machen.
        </ConfirmSheet>
      )}
    </div>
  );
}
