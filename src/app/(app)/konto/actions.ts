"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { setTimeZone } from "@/lib/accounts/time-zone";
import { getSessionActor } from "@/lib/auth/access";

export type TimeZoneState = { tone: "info" | "error"; message: string } | null;

export async function saveTimeZoneAction(
  _state: TimeZoneState,
  form: FormData,
): Promise<TimeZoneState> {
  const actor = await getSessionActor(await headers());
  if (!actor) {
    return {
      tone: "error",
      message: "Deine Sitzung ist abgelaufen. Bitte melde dich neu an.",
    };
  }
  if (!(await setTimeZone(actor, String(form.get("timeZone")), true))) {
    return { tone: "error", message: "Diese Zeitzone ist nicht bekannt." };
  }
  refresh();
  return { tone: "info", message: "Zeitzone gespeichert." };
}
