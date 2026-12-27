"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import {
  AUDIT_RETENTION_MAX_MONTHS,
  changeAuditRetention,
  getAuditRetention,
} from "@/lib/audit/retention";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  confirmedFor,
  enteredDays,
  type TrashFormState,
} from "@/app/_ui/trash-days";
import { currentActor } from "../../../own-workspaces";
import { monthsLabel, retentionLoss } from "./retention-text";

const DENIED = {
  not_found: "Diesen Workspace gibt es nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  totp_required: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
};

/** The form is that of the trash: its "days" are months here. */
export async function changeRetentionAction(
  workspaceId: string,
  _previous: TrashFormState,
  form: FormData,
): Promise<TrashFormState> {
  const actor = await currentActor();
  if (!actor) redirect(SIGN_IN_PATH);
  const { days: months, ...entered } = enteredDays(form);
  const [version, was] = entered.version.split(":");
  const change = (version: number) =>
    changeAuditRetention(actor, workspaceId, {
      months,
      version,
      confirmed: confirmedFor(form, months),
    });
  let result = await change(Number(version));
  if (result.status === "version_conflict") {
    // Another setting of the workspace moved the version: this one is as the form showed it.
    const current = await getAuditRetention(actor, workspaceId);
    if (current.status === "ok" && String(current.months) === was) {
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
        message: `Gib mindestens 1 und höchstens ${AUDIT_RETENTION_MAX_MONTHS} Monate an.`,
        invalid: true,
        entered,
      };
    case "confirmation_required":
      return {
        tone: "error",
        message: retentionLoss(result.lines),
        confirm: { entries: result.lines, days: String(months) },
        entered,
      };
    case "version_conflict": {
      const current = await getAuditRetention(actor, workspaceId);
      if (current.status !== "ok") {
        return { tone: "error", message: DENIED[current.status], entered };
      }
      return {
        tone: "error",
        message: `Die Einstellungen wurden inzwischen geändert. Gespeichert ist: ${monthsLabel(current.months)}. Erneutes Speichern ersetzt das.`,
        entered: {
          ...entered,
          version: `${result.currentVersion}:${current.months}`,
        },
      };
    }
    default:
      return { tone: "error", message: DENIED[result.status], entered };
  }
}
