import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { listAccounts } from "@/lib/accounts/administration";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { ADMIN_ACCOUNTS_PATH, ADMIN_PATH } from "@/lib/auth/routes";
import { AppPage } from "@/app/_ui/app-page";
import { Button, buttonClass } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { Field } from "@/app/_ui/form";
import { AccountList } from "./account-list";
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

  return (
    <AppPage title="Konten">
      <Link href={ADMIN_PATH} className={`${buttonClass("quiet")} self-start`}>
        Zur Administration
      </Link>

      {/* Keyed, so that the inputs follow the address after a navigation. */}
      <form
        key={`${query.search}|${query.status}`}
        action={ADMIN_ACCOUNTS_PATH}
        role="search"
        className="flex flex-col gap-3"
      >
        <Field
          label="Suche nach Name oder E-Mail"
          name="suche"
          type="search"
          defaultValue={query.search}
          autoComplete="off"
          maxLength={200}
        />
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
        <Button type="submit" className="self-start">
          Anzeigen
        </Button>
      </form>

      <section className="flex flex-col gap-3">
        <h2 className="sr-only">Gefundene Konten</h2>
        <AccountList
          accounts={page.items.map((account) => ({
            id: account.id,
            name: account.name,
            email: account.email,
            status: account.status,
            instanceAdmin: account.instanceAdmin,
            secondFactor: account.secondFactor,
            workspaces: account.workspaces.map(({ name }) => name),
            lastSignIn:
              account.lastSignInAt && date.format(account.lastSignInAt),
            own: account.id === session.user.id,
          }))}
        />
      </section>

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
    </AppPage>
  );
}
