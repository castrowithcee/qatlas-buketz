import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { notificationPage } from "./data";
import { NotificationList } from "./notification-list";

export const metadata: Metadata = { title: "Hinweise – Buketz" };

export default async function NotificationsPage() {
  await requireSession();
  const actor = await getSessionActor(await headers());
  if (!actor) notFound();
  return (
    <AppPage title="Hinweise">
      <NotificationList first={await notificationPage(actor, null)} />
    </AppPage>
  );
}
