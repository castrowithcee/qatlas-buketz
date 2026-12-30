"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { changeCalendarTitles } from "@/lib/workspaces/calendar-titles";

export type CalendarTitlesState = { message: string } | null;

export async function changeCalendarTitlesAction(
  workspaceId: string,
  _previous: CalendarTitlesState,
  form: FormData,
): Promise<CalendarTitlesState> {
  const actor = await getSessionActor(await headers());
  if (!actor) redirect(SIGN_IN_PATH);
  const result = await changeCalendarTitles(actor, workspaceId, {
    shown: form.get("shown") === "true",
    version: Number(form.get("version")),
  });
  // Also after a refusal, to show what is stored.
  refresh();
  switch (result.status) {
    case "changed":
      return null;
    case "version_conflict":
      return {
        message:
          "Die Einstellungen wurden inzwischen geändert. Bitte versuche es noch einmal.",
      };
    default:
      return { message: "Dafür fehlt dir die Berechtigung." };
  }
}
