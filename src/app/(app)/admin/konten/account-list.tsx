"use client";

import { useActionState, useEffect, useRef, type ReactNode } from "react";
import type { AccountStatus } from "@/lib/accounts/administration";
import { Button, buttonClass } from "@/app/_ui/button";
import { Check } from "@/app/_ui/choice";
import { Notice } from "@/app/_ui/form";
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
  active: "aktiv",
  locked: "gesperrt",
  deleted: "gelöscht",
};

/** Label and value share a line where there is room for both. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt>{label}:</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

/** The message of the last action; takes the focus, because its button may be gone. */
function Outcome({ state }: { state: NonNullable<AccountState> }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), [state]);
  return (
    <div ref={ref} tabIndex={-1} className="flex flex-col gap-1">
      {state.messages.map((message) => (
        <Notice key={message} tone={state.tone}>
          {message}
        </Notice>
      ))}
    </div>
  );
}

/** One form for all actions, so that the message survives the change or removal of its row. */
export function AccountList({ accounts }: { accounts: AccountRow[] }) {
  const [state, action, pending] = useActionState(accountAction, null);
  const listed = accounts.some((account) => account.id === state?.accountId);

  const form = (accountId: string, intent: string, children: ReactNode) => (
    <form action={action} className="flex flex-col items-start gap-2">
      <input type="hidden" name="intent" value={intent} />
      <input type="hidden" name="accountId" value={accountId} />
      {children}
    </form>
  );
  const submit = (label: string, look?: "danger") => (
    <Button type="submit" look={look} disabled={pending} className="text-sm">
      {label}
    </Button>
  );
  // A native disclosure, so that the confirmation also works without JavaScript.
  const confirm = (label: string, children: ReactNode) => (
    <details className="w-full">
      <summary className={`${buttonClass()} text-sm`}>{label}</summary>
      <div className="border-line rounded-box mt-2 border p-3">{children}</div>
    </details>
  );

  return (
    <div className="flex flex-col gap-3">
      {state && !listed && <Outcome state={state} />}
      {accounts.length === 0 ? (
        <p className="text-muted text-sm">Keine Konten gefunden.</p>
      ) : (
        <ul className="divide-line border-line rounded-box divide-y border">
          {accounts.map((account) => (
            <li
              key={account.id}
              data-account={account.id}
              aria-label={account.name}
              className="flex flex-col gap-3 p-3 text-sm wrap-anywhere hyphens-auto"
            >
              <div className="flex flex-col gap-1">
                <h3 className="font-semibold break-words">
                  {account.name}
                  {account.own ? " (du)" : ""}
                </h3>
                {account.email && (
                  <span className="break-all">{account.email}</span>
                )}
                <dl className="text-muted flex flex-col">
                  <Fact label="Status">
                    <span className="text-fg font-medium">
                      {STATUS_LABELS[account.status]}
                      {account.instanceAdmin ? ", Instanz-Admin" : ""}
                    </span>
                  </Fact>
                  {account.status !== "deleted" && (
                    <>
                      <Fact label="Zweiter Faktor">
                        {account.secondFactor
                          ? "eingerichtet"
                          : "nicht eingerichtet"}
                      </Fact>
                      <Fact label="Workspaces">
                        {account.workspaces.join(", ") || "keine"}
                      </Fact>
                      <Fact label="Letzte Anmeldung">
                        {account.lastSignIn ?? "noch nie"}
                      </Fact>
                    </>
                  )}
                </dl>
              </div>

              {state?.accountId === account.id && <Outcome state={state} />}

              {account.status !== "deleted" && (
                <div className="flex flex-wrap items-start gap-2">
                  {account.status === "active" &&
                    form(
                      account.id,
                      "password",
                      submit("Passwort zurücksetzen"),
                    )}
                  {account.secondFactor &&
                    form(
                      account.id,
                      "secondFactor",
                      submit("Zweitfaktor zurücksetzen"),
                    )}
                  {account.status === "locked" &&
                    form(account.id, "unlock", submit("Entsperren"))}
                  {account.status === "active" &&
                    confirm(
                      "Sperren",
                      form(
                        account.id,
                        "lock",
                        <>
                          <p>
                            {account.name} kann sich nicht mehr anmelden. Alle
                            Sitzungen, Tokens und Übernahmen enden sofort.
                            Entsperren bringt die Tokens nicht zurück.
                          </p>
                          {submit("Jetzt sperren", "danger")}
                        </>,
                      ),
                    )}
                  {confirm(
                    "Löschen",
                    form(
                      account.id,
                      "delete",
                      <>
                        <p className="font-semibold">
                          Das Löschen lässt sich nicht rückgängig machen.
                        </p>
                        <p>
                          Name und Adresse von {account.name} werden entfernt,
                          ebenso Anmeldedaten, Sitzungen, Tokens,
                          Mitgliedschaften, Zuständigkeiten und Personenfelder.
                          Aufgaben, Seiten, Kommentare und Verlauf bleiben unter
                          „Gelöschtes Konto“. Persönliche Bereiche werden nach
                          der Frist des jeweiligen Workspace gelöscht.
                        </p>
                        <Check name="irreversible" required>
                          Ich will {account.name} endgültig löschen
                        </Check>
                        {submit("Endgültig löschen", "danger")}
                      </>,
                    ),
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
