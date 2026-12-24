"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { pushSubscriptionSchema } from "@/lib/api/endpoints/zusammenarbeit";
import { getSessionActor, getSessionFor } from "@/lib/auth/access";
import { accountActor } from "@/lib/auth/actor";
import {
  pushDeviceName,
  removePushDevice,
  signUpPushDevice,
} from "@/lib/notifications/push/devices";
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
