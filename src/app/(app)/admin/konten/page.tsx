import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { listAccounts } from "@/lib/accounts/administration";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { ADMIN_ACCOUNTS_PATH } from "@/lib/auth/routes";
import { listOpenInvitations } from "@/lib/invitations";
import { AppPage } from "@/app/_ui/app-page";
import { Button, buttonClass } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { DataTable } from "@/app/_ui/data-table";
import { Field } from "@/app/_ui/form";
import { InviteButton } from "../invite-form";
import { AccountTable } from "./account-table";
import { accountListPath, readAccountQuery, STATUS_PARAMS } from "./query";

export const metadata: Metadata = { title: "Konten – Buketz" };

const ACCOUNTS_PER_PAGE = 50;
const date = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeStyle: "short",
});

export default async function AccountsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireInstanceAdmin();
  const query = readAccountQuery(await searchParams);
  const page = await listAccounts(await headers(), {
    search: query.search,
    status: query.status ? STATUS_PARAMS[query.status] : undefined,
    limit: ACCOUNTS_PER_PAGE,
    after: query.after,
  });
  if (page.status !== "ok") notFound();
  const invitations = await listOpenInvitations(await headers());
  const validity = (invitation: (typeof invitations)[number]) =>
    invitation.expired
      ? "abgelaufen"
      : `gültig bis ${date.format(invitation.expiresAt)}`;

  return (
    <AppPage title="Konten" action={<InviteButton />}>
      {/* Keyed, so that the inputs follow the address after a navigation. */}
      <form
        key={`${query.search}|${query.status}`}
        action={ADMIN_ACCOUNTS_PATH}
        role="search"
        data-wide
        className="flex max-w-2xl flex-wrap items-end gap-2"
      >
        <div className="min-w-0 flex-1 basis-48">
          <Field
            label="Suche nach Name oder E-Mail"
            name="suche"
            type="search"
            defaultValue={query.search}
            autoComplete="off"
            maxLength={200}
          />
        </div>
        <Select
          label="Status"
          name="status"
          defaultValue={query.status ?? ""}
          empty="Aktiv und gesperrt"
          options={[
            { id: "aktiv", name: "Aktiv" },
            { id: "gesperrt", name: "Gesperrt" },
            { id: "geloescht", name: "Gelöscht" },
          ]}
        />
        <Button type="submit">Anzeigen</Button>
      </form>

      <AccountTable
        accounts={page.items.map((account) => ({
          id: account.id,
          name: account.name,
          email: account.email,
          status: account.status,
          instanceAdmin: account.instanceAdmin,
          secondFactor: account.secondFactor,
          workspaces: account.workspaces.map(({ name }) => name),
          lastSignIn: account.lastSignInAt && date.format(account.lastSignInAt),
          own: account.id === session.user.id,
        }))}
      />

      {(query.after || page.next) && (
        <nav aria-label="Seiten" className="flex flex-wrap gap-2">
          {query.after && (
            <Link
              href={accountListPath({ ...query, after: null })}
              className={buttonClass()}
            >
              Zur ersten Seite
            </Link>
          )}
          {page.next && (
            <Link
              href={accountListPath({ ...query, after: page.next })}
              className={buttonClass()}
            >
              Weitere Konten
            </Link>
          )}
        </nav>
      )}

      {invitations.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-base font-semibold">Offene Einladungen</h2>
          <DataTable
            label="Offene Einladungen"
            head={{ title: "Eingeladen" }}
            rows={invitations}
            name={(invitation) => invitation.name || invitation.email}
            subline={(invitation) =>
              `${invitation.email} · ${validity(invitation)}`
            }
            columns={[
              {
                key: "email",
                title: "E-Mail",
                render: (invitation) => (
                  <span className="block min-w-32 break-all">
                    {invitation.email}
                  </span>
                ),
              },
              { key: "validity", title: "Gültigkeit", render: validity },
            ]}
          />
        </section>
      )}
    </AppPage>
  );
}
