"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import {
  pushSubscriptionSchema,
  quietHoursSchema,
} from "@/lib/api/endpoints/zusammenarbeit";
import { getSessionActor, getSessionFor } from "@/lib/auth/access";
import { accountActor } from "@/lib/auth/actor";
import {
  pushDeviceName,
  removePushDevice,
  signUpPushDevice,
} from "@/lib/notifications/push/devices";
import { setQuietHours } from "@/lib/notifications/quiet-hours";
import { NOTIFICATION_EVENTS } from "@/lib/notifications/rules";
import { setNotificationSetting } from "@/lib/notifications/settings";

/** One switch, sent by useSave or by the form without JavaScript. */
export async function saveNotificationSettingAction(
  _previous: unknown,
  form: FormData,
) {
  const who = await getSessionActor(await headers());
  const event = NOTIFICATION_EVENTS.find((name) => name === form.get("event"));
  const channel = form.get("channel") === "onPhone" ? "onPhone" : "inApp";
  const entered = form.get("value") === "true";
  if (!who || !event) {
    return {
      status: "refused" as const,
      message: "Nicht gespeichert. Melde dich erneut an.",
      entered,
    };
  }
  await setNotificationSetting(who, event, { [channel]: entered });
  refresh();
  // Settings have no version; 1 stands above the 0 the page passes, until it is loaded again.
  return { status: "saved" as const, value: entered, version: 1 };
}

/** All of the quiet hours at once, sent by useSave or by the form without JavaScript. */
export async function saveQuietHoursAction(_previous: unknown, form: FormData) {
  const who = await getSessionActor(await headers());
  const enabled = form.get("enabled") === "true";
  const entered = {
    // The switch submits the form without JavaScript.
    enabled: form.has("toggle") ? !enabled : enabled,
    days: form.getAll("days").map(Number),
    from: String(form.get("from")),
    until: String(form.get("until")),
  };
  const parsed = quietHoursSchema.safeParse(entered);
  if (!who || !parsed.success) {
    return {
      status: "refused" as const,
      message: who
        ? "Nicht gespeichert. Wähle mindestens einen Tag und zwei Uhrzeiten."
        : "Nicht gespeichert. Melde dich erneut an.",
      entered,
    };
  }
  const stored = await setQuietHours(who, parsed.data);
  refresh();
  const value = {
    enabled: stored.enabled,
    days: stored.days,
    from: stored.from,
    until: stored.until,
  };
  return { status: "saved" as const, value, version: 1 };
}

export async function signUpPushDeviceAction(subscription: unknown) {
  const all = await headers();
  const session = await getSessionFor(all);
  const parsed = pushSubscriptionSchema.safeParse(subscription);
  if (!session || !parsed.success) return { status: "invalid" as const };
  const result = await signUpPushDevice(
    accountActor(session.user.id),
    session.session.id,
    parsed.data,
    pushDeviceName(all.get("user-agent")),
  );
  if (result.status === "signed_up") refresh();
  return result;
}

export async function removePushDeviceAction(deviceId: string) {
  const who = await getSessionActor(await headers());
  if (!who) return false;
  await removePushDevice(who, String(deviceId));
  refresh();
  return true;
}
