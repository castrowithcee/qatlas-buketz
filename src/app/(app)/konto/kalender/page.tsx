import type { Metadata } from "next";
import { accountActor } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/page";
import { getCalendarFeed } from "@/lib/calendars/feed";
import { AppPage } from "@/app/_ui/app-page";
import { CalendarSubscription } from "./calendar-feed";

export const metadata: Metadata = { title: "Kalender – Buketz" };

export default async function CalendarAccountPage() {
  const session = await requireSession();
  const feed = await getCalendarFeed(accountActor(session.user.id));
  return (
    <AppPage title="Kalender">
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Buketz in deinem Kalender</h2>
        <p className="text-muted text-sm">
          Füge diese Adresse in Outlook, Google oder Apple als Abo hinzu. Dort
          erscheinen deine Termine und Deadlines, nur zum Lesen.
        </p>
        <CalendarSubscription {...feed} />
      </section>
    </AppPage>
  );
}
