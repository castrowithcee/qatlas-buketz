import { dayName } from "@/app/_ui/log/row-parts";
import { auditAction } from "@/app/_ui/audit-labels";
import { listOpenAuditAlerts, type AuditAlert } from "@/lib/audit/alerts";
import type { Actor } from "@/lib/auth/actor";
import { workspaceLogPath } from "@/lib/auth/routes";
import {
  alertContents,
  alertDuration,
  alertWhere,
} from "@/lib/notifications/text";
import { toLocalTime } from "@/lib/tasks/local-time";
import { actorOf } from "./rows";

export type AlertHint = {
  id: string;
  /** As shown, to be passed on when it is checked. */
  contents: number;
  what: string;
  when: string;
  href: string;
};

export function alertHint(
  alert: AuditAlert,
  workspaceId: string,
  now: string,
  timeZone: string,
): AlertHint {
  const { date, time } = toLocalTime(alert.startedAt, timeZone);
  return {
    id: alert.id,
    contents: alert.contents,
    what: `${actorOf(alert).who} hat ${alertContents(alert.contents)} ${auditAction(alert.action).verb}`,
    when: [
      `${dayName(date, toLocalTime(now, timeZone).date)}, ${time}`,
      `innerhalb von ${alertDuration(alert.startedAt, alert.endedAt)}`,
      alertWhere(alert.place, alert.morePlaces),
    ]
      .filter(Boolean)
      .join(", "),
    href: `${workspaceLogPath(workspaceId)}?vorgang=${alert.lineId}`,
  };
}

/** What stands above the pages of an owner. Null for everybody else, who learns nothing of it. */
export async function readAlertHints(
  actor: Actor,
  workspaceId: string,
  now: string,
  timeZone: string,
): Promise<{ hints: AlertHint[]; more: number } | null> {
  const open = await listOpenAuditAlerts(actor, workspaceId);
  if (open.status !== "ok") return null;
  return {
    hints: open.alerts.map((alert) =>
      alertHint(alert, workspaceId, now, timeZone),
    ),
    more: open.total - open.alerts.length,
  };
}
