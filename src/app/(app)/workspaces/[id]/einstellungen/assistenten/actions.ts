"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { allowAssistant } from "@/lib/assistants/settings";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";

export type AssistantAnswer = { tone: "info" | "error"; message: string };

const REFUSALS = {
  unknown_assistant: "Diesen Assistenten gibt es nicht. Lade die Seite neu.",
  not_found: "Diesen Workspace gibt es nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  totp_required: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
} as const;

export async function allowAssistantAction(
  workspaceId: string,
  provider: string,
  allowed: boolean,
): Promise<AssistantAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) redirect(SIGN_IN_PATH);
  const { status } = await allowAssistant(actor, workspaceId, {
    provider,
    allowed,
  });
  if (status !== "changed") {
    return { tone: "error", message: REFUSALS[status] };
  }
  refresh();
  return {
    tone: "info",
    message: allowed
      ? "Erlaubt. Bestehende Verbindungen erreichen den Workspace wieder."
      : "Abgeschaltet. Das gilt ab dem nächsten Aufruf.",
  };
}
