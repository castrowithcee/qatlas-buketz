import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { notificationPage } from "./data";
import { NotificationList } from "./notification-list";

export const metadata: Metadata = { title: "Hinweise – Qatlas One" };

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ filter?: string | string[] }>;
}) {
  await requireSession();
  const actor = await getSessionActor(await headers());
  if (!actor) notFound();
  const unread = (await searchParams).filter === "ungelesen";
  return (
    <NotificationList
      key={String(unread)}
      accountId={actor.accountId}
      unreadOnly={unread}
      first={await notificationPage(actor, null, unread)}
    />
  );
}
