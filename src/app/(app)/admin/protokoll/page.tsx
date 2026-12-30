import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { listAccountEventPeople } from "@/lib/accounts/administration";
import { EVENT_GROUPS, EVENT_LABELS } from "@/lib/accounts/events";
import { ADMIN_LOG_PATH } from "@/lib/auth/routes";
import { Avatar } from "@/app/_ui/actor";
import { AppPage } from "@/app/_ui/app-page";
import { logQuery, type LogParams } from "@/app/_ui/log/address";
import { Log, type LogFilter } from "@/app/_ui/log/log";
import { loadOlderEvents } from "./actions";
import { readLog } from "./data";
import { toLogRow } from "./rows";

export const metadata: Metadata = { title: "Protokoll – Qatlas One" };

export default async function AccountLogPage({
  searchParams,
}: {
  searchParams: Promise<LogParams>;
}) {
  const now = new Date().toISOString();
  // readLog checks that an instance admin asks.
  const { state, page } = await readLog(await searchParams, null, now);
  const people = await listAccountEventPeople(await headers());
  if (page.status !== "ok" || people.status !== "ok") notFound();

  // A single kind, as an earlier address names it, stays visible and can be taken off.
  const single = (state.filters.art ?? []).flatMap((id) =>
    Object.hasOwn(EVENT_LABELS, id)
      ? [{ id, name: EVENT_LABELS[id as keyof typeof EVENT_LABELS] }]
      : [],
  );
  const filters: LogFilter[] = [
    {
      id: "person",
      name: "Person",
      icon: "account",
      options: people.items.map(({ id, name }) => ({
        id,
        name,
        sign: <Avatar name={name} id={id} />,
      })),
    },
    {
      id: "art",
      name: "Art",
      icon: "filter",
      options: [
        ...Object.entries(EVENT_GROUPS).map(([id, { label }]) => ({
          id,
          name: label,
        })),
        ...single,
      ],
    },
  ];

  return (
    <AppPage title="Protokoll">
      <div data-wide className="min-w-0">
        <Log
          path={ADMIN_LOG_PATH}
          state={state}
          filters={filters}
          first={{ items: page.items.map(toLogRow), next: page.next }}
          total={page.total}
          load={loadOlderEvents.bind(null, logQuery(state), now)}
          now={now}
          timeZone={page.timeZone}
          texts={{
            search: "Protokoll durchsuchen",
            one: "Vorgang",
            many: "Vorgänge",
            empty: {
              title: "Noch keine Vorgänge",
              text: "Änderungen an Konten, Workspaces und Einstellungen erscheinen hier.",
            },
            nothing: {
              title: "Nichts gefunden",
              text: "Kein Vorgang passt zu Suche und Filtern.",
            },
            older: "Ältere Einträge laden",
          }}
        />
      </div>
    </AppPage>
  );
}
