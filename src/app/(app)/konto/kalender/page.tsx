import type { Metadata } from "next";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { accountActor } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/page";
import { getCalendarFeed } from "@/lib/calendars/feed";
import { listOtherCalendars } from "@/lib/calendars/other";
import { AppPage } from "@/app/_ui/app-page";
import { CalendarSubscription } from "./calendar-feed";
import { OtherCalendars } from "./other-calendars";

export const metadata: Metadata = { title: "Kalender – Qatlas One" };

export default async function CalendarAccountPage() {
  const session = await requireSession();
  const actor = accountActor(session.user.id);
  const [feed, others, timeZone] = await Promise.all([
    getCalendarFeed(actor),
    listOtherCalendars(actor),
    getTimeZone(actor),
  ]);
  const format = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
  const synced = Object.fromEntries(
    others.map(({ id, syncedAt }) => [
      id,
      syncedAt && format.format(new Date(syncedAt)),
    ]),
  );
  return (
    <AppPage title="Kalender">
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">
          Qatlas One in deinem Kalender
        </h2>
        <p className="text-muted text-sm">
          Füge diese Adresse in Outlook, Google oder Apple als Abo hinzu. Dort
          erscheinen deine Termine und Deadlines, nur zum Lesen.
        </p>
        <CalendarSubscription {...feed} />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">
          Andere Kalender in Qatlas One
        </h2>
        <p className="text-muted text-sm">
          Sie erscheinen gestreift in deinen Kalenderansichten. Nur du siehst
          sie.
        </p>
        <OtherCalendars calendars={others} synced={synced} />
      </section>
    </AppPage>
  );
}
