"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  addOtherCalendar,
  changeOtherCalendar,
  removeOtherCalendar,
  syncOtherCalendar,
} from "@/lib/calendars/other";
import { normalizeCalendarAddress } from "@/lib/calendars/other-address";
import {
  MAX_OTHER_CALENDARS,
  OTHER_CALENDAR_NAME_MAX,
} from "@/lib/calendars/other-rules";

/** Nothing returned here ever has the address. */
async function actor() {
  const found = await getSessionActor(await headers());
  if (!found) redirect(SIGN_IN_PATH);
  return found;
}

const limited = (retryAfter: number) =>
  `Zu viele Abgleiche in der letzten Stunde. Versuche es in ${Math.max(1, Math.ceil(retryAfter / 60))} Minuten erneut.`;
const NAME = `Gib einen Namen mit höchstens ${OTHER_CALENDAR_NAME_MAX} Zeichen ein.`;
const GONE = "Diesen Kalender gibt es nicht mehr.";
const INVALID = {
  name: NAME,
  address:
    "Gib die Adresse eines Kalenders ein. Sie beginnt mit https:// oder webcal://.",
  color: "Wähle eine Farbe aus der Liste.",
};

export type AddState = {
  message: string;
  field?: keyof typeof INVALID;
  /** The calendar just entered, which empties the form. */
  added?: string;
} | null;

export async function addOtherCalendarAction(
  _state: AddState,
  form: FormData,
): Promise<AddState> {
  const address = String(form.get("address") ?? "");
  const normalized = normalizeCalendarAddress(address);
  const name =
    String(form.get("name") ?? "").trim() ||
    (normalized
      ? new URL(normalized).host.slice(0, OTHER_CALENDAR_NAME_MAX)
      : "");
  const result = await addOtherCalendar(await actor(), {
    // Without an address there is nothing to name it after, and the address is what is wrong.
    name: name || "-",
    address,
    color: String(form.get("color") ?? ""),
  });
  switch (result.status) {
    case "added":
      refresh();
      return {
        message: "Kalender hinzugefügt. Er wird jetzt abgeglichen.",
        added: result.calendar.id,
      };
    case "invalid":
      return { message: INVALID[result.field], field: result.field };
    case "exists":
      return {
        message: "Diesen Kalender hast du schon eingetragen.",
        field: "address",
      };
    case "limit_reached":
      return {
        message: `Du hast schon ${MAX_OTHER_CALENDARS} Kalender eingetragen.`,
      };
    case "limited":
      return { message: limited(result.retryAfter) };
  }
}

/** Null when it worked, else what to say. */
export async function changeOtherCalendarAction(
  id: string,
  change: { name?: string; color?: string; shown?: boolean },
): Promise<string | null> {
  const result = await changeOtherCalendar(await actor(), id, change);
  refresh();
  if (result.status === "changed") return null;
  return result.status === "invalid" ? INVALID[result.field] : GONE;
}

export async function removeOtherCalendarAction(id: string): Promise<void> {
  await removeOtherCalendar(await actor(), id);
  refresh();
}

export async function syncOtherCalendarAction(
  id: string,
): Promise<string | null> {
  const result = await syncOtherCalendar(await actor(), id);
  refresh();
  if (result.status === "started") return null;
  return result.status === "limited" ? limited(result.retryAfter) : GONE;
}
