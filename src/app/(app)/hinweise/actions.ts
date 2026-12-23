"use server";

import { headers } from "next/headers";
import { getSessionActor } from "@/lib/auth/access";
import {
  markAllNotificationsRead,
  markNotificationRead,
} from "@/lib/notifications";
import { notificationPage } from "./data";

const sessionActor = async () => getSessionActor(await headers());

export async function markReadAction(notificationId: string) {
  const who = await sessionActor();
  return who ? markNotificationRead(who, String(notificationId)) : false;
}

/** All up to the newest one that was shown; false when that did not work. */
export async function markAllReadAction(upTo: string) {
  const who = await sessionActor();
  if (!who) return false;
  return (await markAllNotificationsRead(who, String(upTo))) !== null;
}

/** The notifications before the cursor; null when they cannot be read. */
export async function olderNotificationsAction(after: string) {
  const who = await sessionActor();
  const cursor = /^(\d{1,18})_([0-9a-f-]{36})$/.exec(String(after));
  if (!who || !cursor) return null;
  return notificationPage(who, { at: cursor[1]!, id: cursor[2]! });
}
