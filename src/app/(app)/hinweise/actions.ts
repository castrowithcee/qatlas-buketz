"use server";

import { headers } from "next/headers";
import { getSessionActor } from "@/lib/auth/access";
import {
  markAllNotificationsRead,
  markNotificationRead,
  markNotificationUnread,
  removeNotification,
  restoreNotification,
} from "@/lib/notifications";
import { notificationPage } from "./data";

const sessionActor = async () => getSessionActor(await headers());

export async function markReadAction(notificationId: string) {
  const who = await sessionActor();
  return who ? markNotificationRead(who, String(notificationId)) : false;
}

/** See markNotificationUnread. */
export async function markUnreadAction(notificationId: string) {
  const who = await sessionActor();
  return who ? markNotificationUnread(who, String(notificationId)) : null;
}

export async function removeAction(notificationId: string) {
  const who = await sessionActor();
  return who ? removeNotification(who, String(notificationId)) : false;
}

/** See restoreNotification. */
export async function restoreNotificationAction(
  notificationId: string,
  unread: boolean,
) {
  const who = await sessionActor();
  if (!who) return null;
  return restoreNotification(who, String(notificationId), unread === true);
}

/** All up to the newest one that was shown; false when that did not work. */
export async function markAllReadAction(upTo: string) {
  const who = await sessionActor();
  if (!who) return false;
  return (await markAllNotificationsRead(who, String(upTo))) !== null;
}

/** The notifications before the cursor; null when they cannot be read. */
export async function olderNotificationsAction(after: string, unread = false) {
  const who = await sessionActor();
  const cursor = /^(\d{1,18})_([0-9a-f-]{36})$/.exec(String(after));
  if (!who || !cursor) return null;
  const position = { at: cursor[1]!, id: cursor[2]! };
  return notificationPage(who, position, unread === true);
}
