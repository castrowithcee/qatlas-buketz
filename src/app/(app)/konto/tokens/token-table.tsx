"use client";

import { startTransition, useState } from "react";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { DataTable } from "@/app/_ui/data-table";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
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

const stateOf = ({ revoked }: TokenRow) =>
  revoked ? `Widerrufen ${revoked}` : "Aktiv";

/** What the columns say that a phone has no room for. */
const sublineOf = (token: TokenRow) =>
  [
    token.scope,
    token.limits,
    token.prefix,
    `Erzeugt: ${token.created}`,
    `Zuletzt genutzt: ${token.used}`,
    token.revoked && stateOf(token),
  ]
    .filter(Boolean)
    .join(" · ");

export function TokenTable({ tokens }: { tokens: TokenRow[] }) {
  // Above the table: the row moves with its action.
  const [notice, setNotice] = useState<RevokeTokenState>(null);
  const [asked, setAsked] = useState<TokenRow | null>(null);
  const active = tokens.filter(({ revoked }) => !revoked);
  const revoked = tokens.filter(({ revoked }) => revoked);

  function revoke({ id }: TokenRow) {
    setAsked(null);
    setNotice(null);
    startTransition(async () => setNotice(await revokeTokenAction(id)));
  }

  return (
    <div data-wide className="flex flex-col gap-3">
      {notice && <Notice tone={notice.tone}>{notice.message}</Notice>}
      {tokens.length === 0 ? (
        <p className="text-muted text-sm">Noch keine Tokens.</p>
      ) : (
        <DataTable<TokenRow>
          label="API-Tokens"
          groups={[
            { key: "active", rows: active },
            ...(revoked.length > 0
              ? [{ key: "revoked", title: "Widerrufen", rows: revoked }]
              : []),
          ]}
          name={({ name }) => name}
          icon={() => <Icon name="agent" />}
          subline={sublineOf}
          columns={[
            {
              key: "scope",
              title: "Umfang",
              render: ({ scope, limits }) => (
                <span className="block min-w-64 py-1.5 wrap-anywhere">
                  {scope}
                  {limits && <span className="block">{limits}</span>}
                </span>
              ),
            },
            {
              key: "prefix",
              title: "Beginnt mit",
              render: ({ prefix }) => <code>{prefix}</code>,
            },
            {
              key: "created",
              title: "Erzeugt",
              render: ({ created }) => (
                <span className="whitespace-nowrap">{created}</span>
              ),
            },
            {
              key: "used",
              title: "Zuletzt genutzt",
              render: ({ used }) => (
                <span className="whitespace-nowrap">{used}</span>
              ),
            },
            { key: "state", title: "Zustand", render: stateOf },
          ]}
          menu={(token) =>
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
        />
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
