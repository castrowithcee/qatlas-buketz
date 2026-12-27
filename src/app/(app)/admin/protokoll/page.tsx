import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  listAccountEvents,
  type AccountEvent,
} from "@/lib/accounts/administration";
import { SETTING_LABELS } from "@/lib/accounts/events";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { ADMIN_LOG_PATH } from "@/lib/auth/routes";
import { AppPage } from "@/app/_ui/app-page";
import { Button, buttonClass } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { DataTable } from "@/app/_ui/data-table";
import { Field } from "@/app/_ui/form";
import { ACTIONS, logPath, readLogQuery } from "./query";

export const metadata: Metadata = { title: "Protokoll – Buketz" };

const EVENTS_PER_PAGE = 50;

export default async function AccountLogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireInstanceAdmin();
  const query = readLogQuery(await searchParams);
  const page = await listAccountEvents(await headers(), {
    limit: EVENTS_PER_PAGE,
    ...query,
  });
  if (page.status !== "ok") notFound();
  const date = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeStyle: "medium",
    timeZone: page.timeZone,
  });
  const actor = (event: AccountEvent) =>
    event.actor?.name ??
    (event.action === "workspace_purged" || event.action === "version_changed"
      ? "Automatisch"
      : "unbekannt");
  const subject = ({ target, workspace, setting, details }: AccountEvent) => {
    if (workspace) return workspace.name ?? workspace.id;
    if (setting) return SETTING_LABELS[setting] ?? setting;
    if (target) return target.name ?? "Eingeladene Person";
    return details?.secret === false ? String(details.after) : undefined;
  };
  const isFiltered = query.action || query.from || query.to;

  return (
    <AppPage title="Protokoll">
      {/* Keyed, so that the inputs follow the address after a navigation. */}
      <form
        key={`${query.action}|${query.from}|${query.to}`}
        action={ADMIN_LOG_PATH}
        role="search"
        data-wide
        className="flex max-w-2xl flex-wrap items-end gap-2"
      >
        <Select
          label="Art"
          name="art"
          defaultValue={query.action ?? ""}
          empty="Alle Ereignisse"
          options={Object.entries(ACTIONS).map(([id, name]) => ({ id, name }))}
        />
        <Field
          label="Von"
          name="von"
          type="date"
          defaultValue={query.from ?? ""}
        />
        <Field
          label="Bis"
          name="bis"
          type="date"
          defaultValue={query.to ?? ""}
        />
        <Button type="submit">Anzeigen</Button>
      </form>

      {page.items.length === 0 ? (
        <p className="text-muted text-sm">
          {isFiltered ? "Keine passenden Einträge." : "Keine Einträge."}
        </p>
      ) : (
        <DataTable
          label="Protokoll"
          head={{ title: "Ereignis" }}
          rows={page.items}
          name={(event) =>
            `${ACTIONS[event.action]}: ${subject(event) ?? "unbekannt"}`
          }
          subline={(event) =>
            `${actor(event)} · ${date.format(event.createdAt)}`
          }
          columns={[
            {
              key: "actor",
              title: "Ausgeführt von",
              render: (event) => (
                <span className="block wrap-anywhere">{actor(event)}</span>
              ),
            },
            {
              key: "time",
              title: "Zeit",
              render: (event) => (
                <time
                  dateTime={event.createdAt.toISOString()}
                  className="whitespace-nowrap"
                >
                  {date.format(event.createdAt)}
                </time>
              ),
            },
          ]}
        />
      )}
      {(query.before || page.next) && (
        <nav aria-label="Seiten" className="flex flex-wrap gap-2">
          {query.before && (
            <Link
              href={logPath({ ...query, before: null })}
              className={buttonClass()}
            >
              Zu den neuesten Einträgen
            </Link>
          )}
          {page.next && (
            <Link
              href={logPath({ ...query, before: page.next })}
              className={buttonClass()}
            >
              Ältere Einträge
            </Link>
          )}
        </nav>
      )}
    </AppPage>
  );
}
