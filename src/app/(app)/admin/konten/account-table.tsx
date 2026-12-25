"use client";

import { startTransition, useEffect, useRef, useState } from "react";
import type { AccountStatus } from "@/lib/accounts/administration";
import { Avatar } from "@/app/_ui/actor";
import { Check } from "@/app/_ui/choice";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { DataTable } from "@/app/_ui/data-table";
import { Notice } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { Menu, type MenuItem } from "@/app/_ui/menu";
import { accountAction, type AccountState } from "./actions";

export type AccountRow = {
  id: string;
  name: string;
  email: string | null;
  status: AccountStatus;
  instanceAdmin: boolean;
  secondFactor: boolean;
  workspaces: string[];
  lastSignIn: string | null;
  own: boolean;
};

const STATUS_LABELS: Record<AccountStatus, string> = {
  active: "Aktiv",
  locked: "Gesperrt",
  deleted: "Gelöscht",
};

const statusOf = ({ status, instanceAdmin }: AccountRow) =>
  !instanceAdmin
    ? STATUS_LABELS[status]
    : status === "active"
      ? "Instanz-Admin"
      : `${STATUS_LABELS[status]}, Instanz-Admin`;
const factorOf = ({ status, secondFactor }: AccountRow) =>
  status === "deleted"
    ? ""
    : secondFactor
      ? "eingerichtet"
      : "nicht eingerichtet";
const signInOf = ({ status, lastSignIn }: AccountRow) =>
  status === "deleted" ? "" : (lastSignIn ?? "noch nie");

/** What the columns say that a phone has no room for. */
const sublineOf = (account: AccountRow) =>
  account.status === "deleted"
    ? ""
    : [
        account.email,
        `Zweitfaktor ${factorOf(account)}`,
        `Letzte Anmeldung: ${signInOf(account)}`,
      ].join(" · ");

/** Nobody locks or deletes the own account. */
function menuOf({ status, secondFactor, own }: AccountRow): MenuItem[] {
  if (status === "deleted") return [];
  return [
    ...(status === "active"
      ? [{ id: "password", label: "Passwort zurücksetzen" }]
      : []),
    ...(secondFactor
      ? [{ id: "secondFactor", label: "Zweitfaktor zurücksetzen" }]
      : []),
    ...(status === "locked" ? [{ id: "unlock", label: "Entsperren" }] : []),
    ...(status === "active" && !own
      ? [{ id: "lock", label: "Sperren…", danger: true, separated: true }]
      : []),
    ...(own
      ? []
      : [
          {
            id: "delete",
            label: "Löschen…",
            danger: true,
            separated: status !== "active",
          },
        ]),
  ];
}

export function AccountTable({ accounts }: { accounts: AccountRow[] }) {
  // Above the table: a row may be gone after its action.
  const [notice, setNotice] = useState<AccountState>(null);
  const [asked, setAsked] = useState<{
    account: AccountRow;
    intent: "lock" | "delete";
  } | null>(null);
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (notice) region.current!.focus();
  }, [notice]);

  function run(accountId: string, intent: string, form = new FormData()) {
    form.set("accountId", accountId);
    form.set("intent", intent);
    setNotice(null);
    startTransition(async () => setNotice(await accountAction(null, form)));
  }

  return (
    <>
      <div
        ref={region}
        tabIndex={-1}
        className="flex flex-col gap-1 empty:hidden"
      >
        {notice?.messages.map((message) => (
          <Notice key={message} tone={notice.tone}>
            {message}
          </Notice>
        ))}
      </div>
      {accounts.length === 0 ? (
        <p className="text-muted text-sm">Keine Konten gefunden.</p>
      ) : (
        <DataTable<AccountRow>
          label="Konten"
          head={{ title: "Konto" }}
          rows={accounts}
          rowData={(account) => ({ "data-account": account.id })}
          name={(account) => `${account.name}${account.own ? " (du)" : ""}`}
          icon={(account) => <Avatar name={account.name} id={account.id} />}
          subline={sublineOf}
          columns={[
            {
              key: "email",
              title: "E-Mail",
              render: (account) => (
                <span className="block min-w-48 break-all">
                  {account.email}
                </span>
              ),
            },
            {
              key: "workspaces",
              title: "Workspaces",
              render: (account) =>
                account.status !== "deleted" && (
                  <span className="block wrap-anywhere">
                    {account.workspaces.join(", ") || "keine"}
                  </span>
                ),
            },
            { key: "factor", title: "Zweitfaktor", render: factorOf },
            {
              key: "signIn",
              title: "Letzte Anmeldung",
              render: (account) => (
                <span className="whitespace-nowrap">{signInOf(account)}</span>
              ),
            },
            { key: "status", title: "Zustand", keep: true, render: statusOf },
          ]}
          menu={(account) => {
            const items = menuOf(account);
            return (
              items.length > 0 && (
                <span className="noscript:hidden">
                  <Menu
                    look="quiet"
                    label={`Aktionen für ${account.name}`}
                    items={items}
                    onSelect={(id) => {
                      if (id === "lock" || id === "delete") {
                        setAsked({ account, intent: id });
                      } else run(account.id, id);
                    }}
                  />
                </span>
              )
            );
          }}
        />
      )}
      {asked?.intent === "lock" && (
        <ConfirmSheet
          title="Konto sperren"
          confirm="Jetzt sperren"
          onClose={() => setAsked(null)}
          onConfirm={() => {
            run(asked.account.id, "lock");
            setAsked(null);
          }}
        >
          {asked.account.name} kann sich nicht mehr anmelden. Alle Sitzungen,
          Tokens und Übernahmen enden sofort. Entsperren bringt die Tokens nicht
          zurück.
        </ConfirmSheet>
      )}
      {asked?.intent === "delete" && (
        <FormSheet
          title="Konto löschen"
          submit="Endgültig löschen"
          look="danger"
          error={undefined}
          onClose={() => setAsked(null)}
          onSend={async (form) => {
            run(asked.account.id, "delete", form);
            setAsked(null);
          }}
        >
          <p className="font-semibold">
            Das Löschen lässt sich nicht rückgängig machen.
          </p>
          <p className="wrap-anywhere">
            Name und Adresse von {asked.account.name} werden entfernt, ebenso
            Anmeldedaten, Sitzungen, Tokens, Mitgliedschaften, Zuständigkeiten
            und Personenfelder. Aufgaben, Seiten, Kommentare und Verlauf bleiben
            unter „Gelöschtes Konto“. Persönliche Bereiche werden nach der Frist
            des jeweiligen Workspace gelöscht.
          </p>
          <Check name="irreversible" required>
            Ich will {asked.account.name} endgültig löschen
          </Check>
        </FormSheet>
      )}
    </>
  );
}
