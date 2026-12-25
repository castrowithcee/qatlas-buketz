"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  changeWorkspaceTrash,
  getWorkspaceTrash,
  type ChangeWorkspaceTrashResult,
} from "@/lib/workspaces/trash";
import {
  changeWorkspaceHistory,
  getWorkspaceHistory,
} from "@/lib/workspaces/history-days";
import { MAX_TRASH_DAYS } from "@/lib/workspaces/trash-days";
import {
  confirmedFor,
  daysLabel,
  enteredDays,
  lossMessage,
  type TrashFormState,
} from "@/app/_ui/trash-days";
import { renameWorkspace } from "@/lib/workspaces/rename";
import type { RenameFormState } from "./rename-form";

type Denied = Extract<
  ChangeWorkspaceTrashResult["status"],
  "not_found" | "forbidden" | "totp_required"
>;
const DENIED: Record<Denied, string> = {
  not_found: "Diesen Workspace gibt es nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  totp_required: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
};

export async function changeWorkspaceTrashAction(
  workspaceId: string,
  _previous: TrashFormState,
  form: FormData,
): Promise<TrashFormState> {
  const actor = await getSessionActor(await headers());
  if (!actor) redirect(SIGN_IN_PATH);
  const { days, ...entered } = enteredDays(form);
  const result = await changeWorkspaceTrash(actor, workspaceId, {
    days,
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
        message: `Gib mindestens 1 und höchstens ${MAX_TRASH_DAYS} Tage an.`,
        invalid: true,
        entered,
      };
    case "above_limit":
      // The limit changed since the page was shown.
      refresh();
      return {
        tone: "error",
        message: `Die Instanz erlaubt höchstens ${daysLabel(result.maxDays)}.`,
        invalid: true,
        entered,
      };
    case "confirmation_required":
      return {
        tone: "error",
        message: lossMessage(result.entries, "dieses Workspace"),
        confirm: { entries: result.entries, days: String(days) },
        entered,
      };
    case "version_conflict": {
      const current = await getWorkspaceTrash(actor, workspaceId);
      if (current.status !== "ok") {
        return { tone: "error", message: DENIED[current.status], entered };
      }
      return {
        tone: "error",
        message: `Die Dauer wurde inzwischen geändert. Gespeichert ist: ${daysLabel(current.days)}. Erneutes Speichern ersetzt das.`,
        entered: { ...entered, version: String(result.currentVersion) },
      };
    }
    default:
      return { tone: "error", message: DENIED[result.status], entered };
  }
}

const historyLoss = (entries: number) =>
  entries === 0
    ? "Die Aufbewahrung wird kürzer. Jetzt wird dadurch nichts gelöscht. Bitte bestätige die Verkürzung."
    : `${entries === 1 ? "1 Änderung im Verlauf ist damit abgelaufen und wird" : `${entries.toLocaleString("de-DE")} Änderungen im Verlauf sind damit abgelaufen und werden`} endgültig gelöscht. Das lässt sich nicht rückgängig machen.`;

export async function changeWorkspaceHistoryAction(
  workspaceId: string,
  _previous: TrashFormState,
  form: FormData,
): Promise<TrashFormState> {
  const actor = await getSessionActor(await headers());
  if (!actor) redirect(SIGN_IN_PATH);
  const { days, ...entered } = enteredDays(form);
  const result = await changeWorkspaceHistory(actor, workspaceId, {
    days,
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
        message: `Gib mindestens 1 und höchstens ${MAX_TRASH_DAYS} Tage an.`,
        invalid: true,
        entered,
      };
    case "confirmation_required":
      return {
        tone: "error",
        message: historyLoss(result.entries),
        confirm: { entries: result.entries, days: String(days) },
        entered,
      };
    case "version_conflict": {
      const current = await getWorkspaceHistory(actor, workspaceId);
      if (current.status !== "ok") {
        return { tone: "error", message: DENIED[current.status], entered };
      }
      return {
        tone: "error",
        message: `Die Einstellungen wurden inzwischen geändert. Gespeichert ist: ${daysLabel(current.days)}. Erneutes Speichern ersetzt das.`,
        entered: { ...entered, version: String(result.currentVersion) },
      };
    }
    default:
      return { tone: "error", message: DENIED[result.status], entered };
  }
}

export async function renameWorkspaceAction(
  workspaceId: string,
  _previous: RenameFormState,
  form: FormData,
): Promise<RenameFormState> {
  const actor = await getSessionActor(await headers());
  if (!actor) redirect(SIGN_IN_PATH);
  const entered = {
    name: String(form.get("name") ?? ""),
    version: Number(form.get("version")),
  };
  const result = await renameWorkspace(actor, workspaceId, entered);
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: "Gespeichert." };
    case "invalid_name":
      return {
        tone: "error",
        message: "Gib einen Namen mit höchstens 100 Zeichen an.",
        entered,
      };
    case "version_conflict":
      refresh();
      return {
        tone: "error",
        message: `Der Name wurde inzwischen geändert. Gespeichert ist: ${result.currentName}. Erneutes Speichern ersetzt das.`,
        entered: { ...entered, version: result.currentVersion },
      };
    default:
      return { tone: "error", message: DENIED[result.status], entered };
  }
}
