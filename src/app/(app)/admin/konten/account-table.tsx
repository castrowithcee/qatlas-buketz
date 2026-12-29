"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef, useState } from "react";
import type { AccountStatus } from "@/lib/accounts/administration";
import { Avatar } from "@/app/_ui/actor";
import { Chip } from "@/app/_ui/chip";
import { Check } from "@/app/_ui/choice";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { DataTable } from "@/app/_ui/data-table";
import { EmptyState } from "@/app/_ui/empty-state";
import { Notice } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { Menu, type MenuItem } from "@/app/_ui/menu";
import { ADMIN_LOG_PATH } from "@/lib/auth/routes";
import { accountAction, type AccountState } from "./actions";
import { useFieldError } from "@/app/_ui/field-error";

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

function statusOf({ status, instanceAdmin }: AccountRow) {
  const label = instanceAdmin
    ? status === "active"
      ? "Instanz-Admin"
      : `${STATUS_LABELS[status]}, Instanz-Admin`
    : STATUS_LABELS[status];
  if (status === "locked") return <Chip tone="notice">{label}</Chip>;
  return instanceAdmin ? <Chip tone="accent">{label}</Chip> : label;
}
const factorOf = ({ status, secondFactor }: AccountRow) =>
  status === "deleted"
    ? ""
    : secondFactor
      ? "Eingerichtet"
      : "Nicht eingerichtet";
const signInOf = ({ status, lastSignIn }: AccountRow) =>
  status === "deleted" ? "" : (lastSignIn ?? "noch nie");

/** What the columns say that a phone has no room for. */
const sublineOf = (account: AccountRow) =>
  account.status === "deleted"
    ? ""
    : `${account.secondFactor ? "Mit" : "Ohne"} Zwei-Faktor, zuletzt ${signInOf(account)}`;

/** Nobody locks or deletes the own account. */
function menuOf({ status, secondFactor, own }: AccountRow): MenuItem[] {
  if (status === "deleted")
    return [{ id: "log", label: "Im Protokoll zeigen" }];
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
  const confirmed = useFieldError();
  const [asked, setAsked] = useState<{
    account: AccountRow;
    intent: "lock" | "delete";
  } | null>(null);
  const router = useRouter();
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
        <EmptyState title="Kein Konto gefunden">
          Prüfe die Schreibweise oder wechsle den Filter.
        </EmptyState>
      ) : (
        <DataTable<AccountRow>
          label="Konten"
          head={{ title: "Konto" }}
          rows={accounts}
          rowData={(account) => ({ "data-account": account.id })}
          name={(account) => `${account.name}${account.own ? " (du)" : ""}`}
          icon={(account) => <Avatar name={account.name} id={account.id} />}
          detail={(account) => account.email}
          subline={sublineOf}
          columns={[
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
            { key: "factor", title: "Zwei-Faktor", render: factorOf },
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
              <span className="noscript:hidden">
                <Menu
                  look="quiet"
                  label={`Aktionen für ${account.name}`}
                  items={items}
                  onSelect={(id) => {
                    if (id === "log") {
                      router.push(`${ADMIN_LOG_PATH}?person=${account.id}`);
                    } else if (id === "lock" || id === "delete") {
                      setAsked({ account, intent: id });
                    } else run(account.id, id);
                  }}
                />
              </span>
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
          <Check name="irreversible" required {...confirmed.control}>
            Ich will {asked.account.name} endgültig löschen
          </Check>
          {confirmed.error}
        </FormSheet>
      )}
    </>
  );
}
