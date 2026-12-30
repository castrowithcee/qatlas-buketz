import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { NOTIFICATIONS_PATH } from "@/lib/auth/routes";
import {
  listPushDevices,
  pushPublicKey,
} from "@/lib/notifications/push/devices";
import { getQuietHours } from "@/lib/notifications/quiet-hours";
import { getNotificationSettings } from "@/lib/notifications/settings";
import { EventSwitches } from "./event-switches";
import { PhoneSection } from "./phone-section";
import { QuietHoursSection } from "./quiet-hours-section";

export const metadata: Metadata = { title: "Hinweise einstellen – Qatlas One" };

const date = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeZone: "UTC",
});

export default async function NotificationSettingsPage() {
  const session = await requireSession();
  const actor = await getSessionActor(await headers());
  if (!actor) notFound();
  const [settings, publicKey, devices, quiet] = await Promise.all([
    getNotificationSettings(actor),
    pushPublicKey(),
    listPushDevices(actor),
    getQuietHours(actor),
  ]);
  const { timeZone, ...quietHours } = quiet;
  const back = { href: NOTIFICATIONS_PATH, label: "Hinweise" };
  return (
    <AppPage title="Hinweise einstellen" back={back} crumb={back}>
      <section aria-labelledby="where" className="flex flex-col gap-2">
        <h2 id="where" className="font-[650]">
          Worüber und wo
        </h2>
        <EventSwitches
          accountId={session.user.id}
          settings={settings}
          phone={publicKey !== null}
        />
      </section>
      <section aria-labelledby="phone" className="flex flex-col gap-2">
        <h2 id="phone" className="font-[650]">
          Handy
        </h2>
        <PhoneSection
          publicKey={publicKey}
          devices={devices.map(({ id, name, createdAt }) => ({
            id,
            name,
            date: date.format(new Date(createdAt)),
          }))}
        />
      </section>
      <section aria-labelledby="quiet" className="flex flex-col gap-2">
        <h2 id="quiet" className="font-[650]">
          Ruhezeit
        </h2>
        <QuietHoursSection
          accountId={session.user.id}
          hours={quietHours}
          timeZone={timeZone}
        />
      </section>
    </AppPage>
  );
}
