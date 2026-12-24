"use server";

import { headers } from "next/headers";
import { getSessionActor } from "@/lib/auth/access";
import { findPushDevice } from "@/lib/notifications/push/devices";

/**
 * The id of the device of this account with this endpoint, null when there is none. Undefined
 * without a session, which says nothing about the browser.
 */
export async function pushDeviceAction(endpoint: string) {
  const who = await getSessionActor(await headers());
  return who ? findPushDevice(who, String(endpoint)) : undefined;
}
