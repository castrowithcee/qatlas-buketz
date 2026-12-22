import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  listAccountEvents,
  type AccountEvent,
} from "@/lib/accounts/administration";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { ADMIN_LOG_PATH, ADMIN_PATH } from "@/lib/auth/routes";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";

export const metadata: Metadata = { title: "Protokoll – Buketz" };

const EVENTS_PER_PAGE = 50;
// At most 18 digits, so that the value always fits the bigint of the database.
const EVENT_ID = /^[1-9]\d{0,17}$/;
const date = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeStyle: "medium",
});

const ACTIONS: Record<AccountEvent["action"], string> = {
  locked: "Konto gesperrt",
  unlocked: "Konto entsperrt",
  password_reset: "Passwort zurückgesetzt",
  second_factor_reset: "Zweitfaktor zurückgesetzt",
  deleted: "Konto gelöscht",
};

export default async function AccountLogPage({
  searchParams,
}: {
  searchParams: Promise<{ vor?: string | string[] }>;
}) {
  await requireInstanceAdmin();
  const { vor } = await searchParams;
  const before = typeof vor === "string" && EVENT_ID.test(vor) ? vor : null;
  const page = await listAccountEvents(await headers(), {
    limit: EVENTS_PER_PAGE,
    before,
  });
  if (page.status !== "ok") notFound();

  return (
    <AppPage title="Protokoll">
      <Link href={ADMIN_PATH} className={`${buttonClass("quiet")} self-start`}>
        Zur Administration
      </Link>
      {page.items.length === 0 ? (
        <p className="text-muted text-sm">Keine Einträge.</p>
      ) : (
        <ul className="divide-line border-line rounded-box divide-y border">
          {page.items.map((event) => (
            <li key={event.id} className="flex flex-col gap-1 p-3 text-sm">
              <time
                dateTime={event.createdAt.toISOString()}
                className="text-muted"
              >
                {date.format(event.createdAt)}
              </time>
              <span className="font-semibold">{ACTIONS[event.action]}</span>
              <span className="break-words">
                Ausgeführt von: {event.actor?.name ?? "unbekannt"}
              </span>
              <span className="break-words">
                Betroffenes Konto: {event.target?.name ?? "unbekannt"}
              </span>
            </li>
          ))}
        </ul>
      )}
      {(before || page.next) && (
        <nav aria-label="Seiten" className="flex flex-wrap gap-2">
          {before && (
            <Link href={ADMIN_LOG_PATH} className={buttonClass()}>
              Zu den neuesten Einträgen
            </Link>
          )}
          {page.next && (
            <Link
              href={`${ADMIN_LOG_PATH}?${new URLSearchParams({ vor: page.next })}`}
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
