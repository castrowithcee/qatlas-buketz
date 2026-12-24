"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { getSessionActor } from "@/lib/auth/access";
import { inspectionPath } from "@/lib/auth/routes";
import {
  answerInspection,
  changeInspectionSettings,
  endInspection,
  listInspectionApprovers,
  listInspections,
  startInspection,
  type InspectionRules,
} from "@/lib/inspection";
import { INSPECTION_REASON_MAX_LENGTH } from "@/lib/inspection/rules";
import { changeDepartureDays, extendFormerArea } from "@/lib/personal";
import type { DepartureDays } from "@/lib/personal/departure-rules";
import { fromLocalTime } from "@/lib/tasks/local-time";

export type InspectionAnswer = { tone: "info" | "error"; message: string };

const SIGNED_OUT = "Deine Sitzung ist abgelaufen. Bitte melde dich neu an.";
const DENIED = {
  not_found: "Diesen Workspace gibt es nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  instance_admin:
    "Als Instanz-Admin kannst du keinen persönlichen Bereich öffnen.",
  totp_required: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
} as const;
const NOT_STARTED = {
  ...DENIED,
  access_off: "Der Zugriff ist in diesem Workspace ausgeschaltet.",
  own_area: "Das ist dein eigener Bereich.",
  invalid_reason: `Gib eine Begründung mit höchstens ${INSPECTION_REASON_MAX_LENGTH} Zeichen an.`,
  invalid_end: "Das Enddatum darf nicht in der Vergangenheit liegen.",
  nothing_to_inspect: "Diese Person hat keinen persönlichen Bereich.",
  no_approver:
    "Es gibt niemanden, der zustimmen könnte. Gib einer weiteren Person das Recht dazu.",
  invalid_approver:
    "Diese Person kann nicht mehr zustimmen. Wähle eine andere.",
} as const;

const sessionActor = async () => getSessionActor(await headers());

/** Whom the actor can ask to agree to an inspection of the member. */
export async function approversAction(workspaceId: string, memberId: string) {
  const actor = await sessionActor();
  return actor ? listInspectionApprovers(actor, workspaceId, memberId) : [];
}

export async function startInspectionAction(
  workspaceId: string,
  input: {
    memberId: string;
    reason: string;
    /** The last day for the account, YYYY-MM-DD. Null: until it is ended. */
    lastDay: string | null;
    approverId: string | null;
  },
): Promise<{ href: string } | InspectionAnswer> {
  const error = (message: string) => ({ tone: "error" as const, message });
  const actor = await sessionActor();
  if (!actor) return error(SIGNED_OUT);
  const { memberId, reason, lastDay, approverId } = input;
  let until: Date | null = null;
  if (lastDay !== null) {
    const zone = await getTimeZone(actor);
    const lastMinute =
      /^\d{4}-\d{2}-\d{2}$/.test(lastDay) &&
      fromLocalTime({ date: lastDay, time: "23:59" }, zone);
    if (!lastMinute) return error("Gib ein Enddatum an.");
    until = new Date(Date.parse(lastMinute) + 59_000);
  }
  const result = await startInspection(actor, workspaceId, {
    memberId,
    reason,
    until,
    approverId,
  });
  if (!("id" in result)) return error(NOT_STARTED[result.status]);
  const { status, id } = result;
  refresh();
  if (status === "requested") {
    return { tone: "info", message: "Die Zustimmung ist angefragt." };
  }
  // A running one may be a request, which there is nothing to look at of yet.
  const isOpen =
    status === "open" ||
    (await listInspections(actor, workspaceId)).some(
      (one) => one.id === id && one.state === "open",
    );
  return isOpen
    ? { href: inspectionPath(workspaceId, id) }
    : error("Du hast den Zugriff schon angefragt. Es fehlt die Zustimmung.");
}

const GONE = "Dieser Zugriff ist schon zu Ende.";

export async function endInspectionAction(
  inspectionId: string,
): Promise<InspectionAnswer> {
  const actor = await sessionActor();
  if (!actor) return { tone: "error", message: SIGNED_OUT };
  const { status } = await endInspection(actor, inspectionId);
  if (status === "not_yours") {
    return {
      tone: "error",
      message: "Eine Anfrage zieht nur zurück, wer sie gestellt hat.",
    };
  }
  refresh();
  return {
    tone: "info",
    message:
      status === "ended"
        ? "Zugriff beendet."
        : status === "withdrawn"
          ? "Anfrage zurückgezogen."
          : GONE,
  };
}

export async function answerInspectionAction(
  inspectionId: string,
  agree: boolean,
): Promise<InspectionAnswer> {
  const actor = await sessionActor();
  if (!actor) return { tone: "error", message: SIGNED_OUT };
  const { status } = await answerInspection(actor, inspectionId, agree);
  switch (status) {
    case "open":
      refresh();
      return { tone: "info", message: "Zugestimmt. Der Bereich ist offen." };
    case "declined":
      refresh();
      return { tone: "info", message: "Zugriff abgelehnt." };
    case "not_yours":
      return {
        tone: "error",
        message: "Diese Anfrage beantwortet jemand anders.",
      };
    case "not_requested":
    case "not_found":
      refresh();
      return { tone: "info", message: "Diese Anfrage ist nicht mehr offen." };
    default:
      return { tone: "error", message: DENIED[status] };
  }
}

export async function changeInspectionRuleAction(
  workspaceId: string,
  change: Partial<InspectionRules>,
): Promise<InspectionAnswer> {
  const actor = await sessionActor();
  if (!actor) return { tone: "error", message: SIGNED_OUT };
  const { status } = await changeInspectionSettings(actor, workspaceId, change);
  if (status !== "changed") {
    return {
      tone: "error",
      message:
        status === "invalid"
          ? "Dieser Wert ist nicht möglich."
          : DENIED[status],
    };
  }
  refresh();
  return { tone: "info", message: "Gespeichert." };
}

const IMPOSSIBLE = "Dieser Wert ist nicht möglich.";

export async function changeDepartureDaysAction(
  workspaceId: string,
  days: DepartureDays,
): Promise<InspectionAnswer> {
  const actor = await sessionActor();
  if (!actor) return { tone: "error", message: SIGNED_OUT };
  const { status } = await changeDepartureDays(actor, workspaceId, days);
  if (status !== "changed") {
    return {
      tone: "error",
      message: status === "invalid" ? IMPOSSIBLE : DENIED[status],
    };
  }
  refresh();
  return { tone: "info", message: "Gespeichert." };
}

export async function extendFormerAreaAction(
  workspaceId: string,
  areaId: string,
  days: DepartureDays,
): Promise<InspectionAnswer> {
  const actor = await sessionActor();
  if (!actor) return { tone: "error", message: SIGNED_OUT };
  const { status } = await extendFormerArea(actor, workspaceId, areaId, days);
  if (status === "extended") {
    refresh();
    return { tone: "info", message: "Frist verlängert." };
  }
  if (status === "deleting" || status === "not_found") {
    refresh();
    return {
      tone: "error",
      message:
        status === "deleting"
          ? "Der Bereich wird schon gelöscht."
          : "Diesen Bereich gibt es hier nicht mehr.",
    };
  }
  return {
    tone: "error",
    message: status === "invalid" ? IMPOSSIBLE : DENIED[status],
  };
}
