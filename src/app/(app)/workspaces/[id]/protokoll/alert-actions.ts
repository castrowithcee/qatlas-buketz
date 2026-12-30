"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import {
  AUDIT_ALERT_MAX_CONTENTS,
  changeAuditAlertThreshold,
  checkAuditAlert,
  getAuditAlertThreshold,
  muteAuditAlert,
  unmuteAuditAlert,
  type AuditAlertAction,
} from "@/lib/audit/alerts";
import type { AuditCheck } from "@/lib/audit";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { enteredDays, type TrashFormState } from "@/app/_ui/trash-days";
import { currentActor } from "../../../own-workspaces";
import { thresholdLabel } from "./alert-text";
import { UUID } from "./query";

// The arguments come from the client. Who may do this is checked by the operations.

/** `seen`: the number of contents that the person was shown. Null when nothing could be done. */
export async function checkAlertAction(
  workspaceId: string,
  alertId: string,
  seen: number,
): Promise<{ status: "checked" | "changed"; alert: AuditCheck } | null> {
  const actor = await currentActor();
  if (!actor || !UUID.test(workspaceId)) return null;
  const result = await checkAuditAlert(actor, workspaceId, alertId, seen);
  if (result.status !== "checked" && result.status !== "changed") return null;
  refresh();
  return result;
}

/** False when nothing could be done. */
export async function muteAlertAction(workspaceId: string, alertId: string) {
  const actor = await currentActor();
  if (!actor || !UUID.test(workspaceId)) return false;
  const result = await muteAuditAlert(actor, workspaceId, alertId);
  if (result.status !== "muted") return false;
  refresh();
  return true;
}

export async function unmuteAlertAction(
  workspaceId: string,
  tokenId: string,
  action: AuditAlertAction,
) {
  const actor = await currentActor();
  if (!actor || !UUID.test(workspaceId)) return false;
  const result = await unmuteAuditAlert(actor, workspaceId, tokenId, action);
  if (result.status !== "unmuted") return false;
  refresh();
  return true;
}

const DENIED = {
  not_found: "Diesen Workspace gibt es nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  totp_required: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
};

const settingText = (contents: number | null) =>
  contents === null ? "Nicht melden" : thresholdLabel(contents);

/** The form is that of the trash: its "days" are contents here, and "unlimited" means never. */
export async function changeThresholdAction(
  workspaceId: string,
  _previous: TrashFormState,
  form: FormData,
): Promise<TrashFormState> {
  const actor = await currentActor();
  if (!actor) redirect(SIGN_IN_PATH);
  const { days, ...entered } = enteredDays(form);
  const contents = days === "unlimited" ? null : days;
  const [version, was] = entered.version.split(":");
  const change = (version: number) =>
    changeAuditAlertThreshold(actor, workspaceId, { contents, version });
  let result = await change(Number(version));
  if (result.status === "version_conflict") {
    // Another setting of the workspace moved the version: this one is as the form showed it.
    const current = await getAuditAlertThreshold(actor, workspaceId);
    if (
      current.status === "ok" &&
      String(current.contents ?? "unlimited") === was
    ) {
      result = await change(current.version);
    }
  }
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: "Gespeichert." };
    case "invalid":
      return {
        tone: "error",
        message: `Gib mindestens 1 und höchstens ${AUDIT_ALERT_MAX_CONTENTS.toLocaleString("de-DE")} Inhalte an.`,
        invalid: true,
        entered,
      };
    case "version_conflict": {
      const current = await getAuditAlertThreshold(actor, workspaceId);
      if (current.status !== "ok") {
        return { tone: "error", message: DENIED[current.status], entered };
      }
      return {
        tone: "error",
        message: `Die Einstellungen wurden inzwischen geändert. Gespeichert ist: ${settingText(current.contents)}. Erneutes Speichern ersetzt das.`,
        entered: {
          ...entered,
          version: `${result.currentVersion}:${current.contents ?? "unlimited"}`,
        },
      };
    }
    default:
      return { tone: "error", message: DENIED[result.status], entered };
  }
}
