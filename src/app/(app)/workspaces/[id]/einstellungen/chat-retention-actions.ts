"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { changeChatRetention, getChatRetention } from "@/lib/chat";
import {
  CHAT_RETENTION_MAX_DAYS,
  CHAT_RETENTION_MIN_DAYS,
} from "@/lib/chat/rules";
import { retentionLabel, retentionLoss } from "@/app/_ui/chat/retention-text";
import {
  confirmedFor,
  enteredDays,
  type TrashFormState,
} from "@/app/_ui/trash-days";
import { currentActor } from "../../../own-workspaces";

const DENIED = {
  not_found: "Diesen Workspace gibt es nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  totp_required: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
};

export async function changeChatRetentionAction(
  workspaceId: string,
  _previous: TrashFormState,
  form: FormData,
): Promise<TrashFormState> {
  const actor = await currentActor();
  if (!actor) redirect(SIGN_IN_PATH);
  const { days, ...entered } = enteredDays(form);
  const result = await changeChatRetention(actor, workspaceId, {
    days: days === "unlimited" ? null : days,
    version: Number(entered.version),
    confirmed: confirmedFor(form, days),
  });
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: "Gespeichert." };
    case "invalid":
      return {
        tone: "error",
        message: `Gib mindestens ${CHAT_RETENTION_MIN_DAYS} und höchstens ${CHAT_RETENTION_MAX_DAYS} Tage an.`,
        invalid: true,
        entered,
      };
    case "confirmation_required":
      return {
        tone: "error",
        message: retentionLoss(result.messages),
        confirm: { entries: result.messages, days: String(days) },
        entered,
      };
    case "version_conflict": {
      const current = await getChatRetention(actor, workspaceId);
      if (!current) {
        return { tone: "error", message: DENIED.not_found, entered };
      }
      const { days: now, next } = current;
      return {
        tone: "error",
        message: `Die Einstellungen wurden inzwischen geändert. Gespeichert ist: ${retentionLabel(next?.days ?? now)}. Erneutes Speichern ersetzt das.`,
        entered: { ...entered, version: String(result.currentVersion) },
      };
    }
    default:
      return { tone: "error", message: DENIED[result.status], entered };
  }
}

/** Goes back to the time that still counts. Without a shorter one that waits nothing happens. */
export async function takeBackChatRetentionAction(
  workspaceId: string,
): Promise<void> {
  const actor = await currentActor();
  if (!actor) redirect(SIGN_IN_PATH);
  const current = await getChatRetention(actor, workspaceId);
  if (current?.next) {
    const { days, version } = current;
    await changeChatRetention(actor, workspaceId, {
      ...{ days, version, confirmed: null },
    });
  }
  // Whatever became of it, the page shows it.
  refresh();
}
