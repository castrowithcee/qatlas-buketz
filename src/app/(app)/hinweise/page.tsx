import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { NOTIFICATION_SETTINGS_PATH } from "@/lib/auth/routes";
import { notificationPage } from "./data";
import { NotificationList } from "./notification-list";

export const metadata: Metadata = { title: "Hinweise – Buketz" };

export default async function NotificationsPage() {
  await requireSession();
  const actor = await getSessionActor(await headers());
  if (!actor) notFound();
  return (
    <AppPage
      title="Hinweise"
      action={
        <Link
          href={NOTIFICATION_SETTINGS_PATH}
          aria-label="Hinweise einstellen"
          title="Hinweise einstellen"
          className={buttonClass("quiet", "square")}
        >
          <Icon name="settings" />
        </Link>
      }
    >
      <NotificationList first={await notificationPage(actor, null)} />
    </AppPage>
  );
}
