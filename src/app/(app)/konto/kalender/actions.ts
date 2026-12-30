"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  disableCalendarFeed,
  enableCalendarFeed,
  renewCalendarFeed,
  saveCalendarFeedSelection,
} from "@/lib/calendars/feed";

/** Of the session, so that only the person itself manages its address. */
async function actor() {
  const found = await getSessionActor(await headers());
  if (!found) redirect(SIGN_IN_PATH);
  return found;
}

export async function enableCalendarFeedAction(): Promise<void> {
  await enableCalendarFeed(await actor());
  refresh();
}

export async function renewCalendarFeedAction(): Promise<void> {
  await renewCalendarFeed(await actor());
  refresh();
}

export async function disableCalendarFeedAction(): Promise<void> {
  await disableCalendarFeed(await actor());
  refresh();
}

export async function saveCalendarSelectionAction(
  _state: { message: string } | null,
  form: FormData,
): Promise<{ message: string }> {
  await saveCalendarFeedSelection(await actor(), {
    workspaceIds: form.getAll("workspace").map(String),
    includeWatched: form.get("watched") === "on",
  });
  refresh();
  return { message: "Gespeichert." };
}
