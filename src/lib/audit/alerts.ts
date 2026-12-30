import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import type { AdministrationDenied } from "@/lib/permissions";
import { whole } from "@/lib/workspaces/trash";
import {
  asOwner,
  type AuditActor,
  type AuditCheck,
  type AuditPlace,
} from "./index";

/**
 * What the owners of a workspace are told of: somebody deleted, moved or exported much in a short time, see
 * app.count_audit_entry. An alert is about one actor and one kind of action, wherever that happened, so it can have
 * several lines of the log. All of this is for an owner in person with a confirmed TOTP, never for a token. The mark of a
 * single line, which a token of an owner reads as well, comes with it, see AuditLine.alert.
 */

export const AUDIT_ALERT_ACTIONS = ["deleted", "moved", "exported"] as const;
export type AuditAlertAction = (typeof AUDIT_ALERT_ACTIONS)[number];
export const AUDIT_ALERT_MINUTES = 10;
export const AUDIT_ALERT_MAX_CONTENTS = 10_000;
/** How many of the open ones are named. */
const MAX_OPEN = 20;

export type AuditAlert = {
  id: string;
  /** The line with most of it. */
  lineId: string;
  action: AuditAlertAction;
  actor: AuditActor;
  contents: number;
  /** ISO 8601 in UTC, of the first and the last that belongs to it. */
  startedAt: string;
  endedAt: string;
  /** Of that line. Null for what concerns the workspace itself. */
  place: AuditPlace | null;
  morePlaces: number;
};

/** Those that no owner has checked, the last first, without what the actor did in person. total counts all of them. */
export function listOpenAuditAlerts(
  actor: Actor,
  workspaceId: string,
): Promise<
  | { status: "ok"; alerts: AuditAlert[]; total: number }
  | { status: AdministrationDenied }
> {
  return asOwner(actor, workspaceId, async (client) => {
    const { rows } = await client.query<{
      open: { alerts: AuditAlert[]; total: number };
    }>("SELECT app.read_open_audit_alerts($1, $2) AS open", [
      workspaceId,
      MAX_OPEN,
    ]);
    return { status: "ok" as const, ...rows[0]!.open };
  });
}

export type CheckAuditAlertResult =
  /** Also when another owner was faster, who stays the one that checked it. */
  | { status: "checked"; alert: AuditCheck }
  /** Nothing changed: more came since. alert.contents is to be passed on once the person knows. */
  | { status: "changed"; alert: AuditCheck }
  | { status: AdministrationDenied };

/**
 * For all owners. The lines stay as they are. seen: the contents that the person was told of. not_found also for an
 * alert of another workspace.
 */
export function checkAuditAlert(
  actor: Actor,
  workspaceId: string,
  alertId: string,
  seen: number,
): Promise<CheckAuditAlertResult> {
  return asOwner(actor, workspaceId, async (client) => {
    if (!z.guid().safeParse(alertId).success) {
      return { status: "not_found" as const };
    }
    const { rows } = await client.query<{ result: CheckAuditAlertResult }>(
      "SELECT app.check_audit_alert($1, $2, $3) AS result",
      [workspaceId, alertId, z.int().safeParse(seen).data ?? null],
    );
    return rows[0]!.result;
  });
}

/** Of one token the notification of one kind of action is turned off. */
export type AuditMute = {
  tokenId: string;
  action: AuditAlertAction;
  /** Of the token as the log names it. */
  name: string;
  /** For whom it acts. */
  account: string;
  workspaceAgent: boolean;
};

/** Without tokens that are revoked or have run out. */
export function listAuditMutes(
  actor: Actor,
  workspaceId: string,
): Promise<
  { status: "ok"; mutes: AuditMute[] } | { status: AdministrationDenied }
> {
  return asOwner(actor, workspaceId, async (client) => {
    const { rows } = await client.query<{ mutes: AuditMute[] }>(
      "SELECT app.read_audit_mutes($1) AS mutes",
      [workspaceId],
    );
    return { status: "ok" as const, mutes: rows[0]!.mutes };
  });
}

/** Those of these alerts whose token the actor can mute. Empty for everybody else. */
export async function listMutableAuditAlerts(
  actor: Actor,
  workspaceId: string,
  alertIds: string[],
): Promise<Set<string>> {
  if (alertIds.length === 0) return new Set();
  const result = await asOwner(actor, workspaceId, async (client) => {
    const { rows } = await client.query<{ ids: string[] }>(
      "SELECT app.read_mutable_audit_alerts($1, $2)::text[] AS ids",
      [workspaceId, alertIds],
    );
    return { status: "ok" as const, ids: rows[0]!.ids };
  });
  return new Set(result.status === "ok" ? result.ids : []);
}

/**
 * No more notifications of this kind of action by the token of the alert. The log keeps the mark. not_found also for an
 * alert of another workspace and for one that no token made.
 */
export function muteAuditAlert(
  actor: Actor,
  workspaceId: string,
  alertId: string,
): Promise<{ status: "muted" } | { status: AdministrationDenied }> {
  return asOwner(actor, workspaceId, async (client) => {
    if (!z.guid().safeParse(alertId).success) {
      return { status: "not_found" as const };
    }
    const { rows } = await client.query<{
      result: { status: "muted" | "not_found" };
    }>("SELECT app.mute_audit_alert($1, $2) AS result", [workspaceId, alertId]);
    return rows[0]!.result;
  });
}

export function unmuteAuditAlert(
  actor: Actor,
  workspaceId: string,
  tokenId: string,
  action: AuditAlertAction,
): Promise<{ status: "unmuted" } | { status: AdministrationDenied }> {
  return asOwner(actor, workspaceId, async (client) => {
    if (!z.guid().safeParse(tokenId).success) {
      return { status: "not_found" as const };
    }
    const { rows } = await client.query<{
      result: { status: "unmuted" | "not_found" };
    }>("SELECT app.unmute_audit_alert($1, $2, $3) AS result", [
      workspaceId,
      tokenId,
      action,
    ]);
    return rows[0]!.result;
  });
}

export type AuditAlertThreshold = {
  /** From how many within AUDIT_ALERT_MINUTES on the owners are told. Null for never. */
  contents: number | null;
  /** Of all settings of the workspace. */
  version: number;
};

export function getAuditAlertThreshold(
  actor: Actor,
  workspaceId: string,
): Promise<
  ({ status: "ok" } & AuditAlertThreshold) | { status: AdministrationDenied }
> {
  return asOwner(actor, workspaceId, async (client) => {
    const { rows } = await client.query<AuditAlertThreshold>(
      "SELECT audit_alert_from AS contents, version FROM workspace_setting WHERE workspace_id = $1",
      [workspaceId],
    );
    return { status: "ok" as const, ...rows[0]! };
  });
}

export type ChangeAuditAlertThresholdResult =
  | ({ status: "changed" } & AuditAlertThreshold)
  | { status: "invalid" }
  | { status: "version_conflict"; currentVersion: number }
  | { status: AdministrationDenied };

const contentsSchema = z.int().min(1).max(AUDIT_ALERT_MAX_CONTENTS).nullable();

/** Counts for what happens from now on. The change is a line of the log, see app.audit_alert_setting. */
export async function changeAuditAlertThreshold(
  actor: Actor,
  workspaceId: string,
  input: { contents: unknown; version: number },
): Promise<ChangeAuditAlertThresholdResult> {
  const contents = contentsSchema.safeParse(input.contents);
  if (!contents.success) return { status: "invalid" };
  return asOwner(actor, workspaceId, async (client) => {
    const { rows } = await client.query<{
      result: Exclude<
        ChangeAuditAlertThresholdResult,
        { status: AdministrationDenied | "invalid" }
      >;
    }>("SELECT app.change_audit_alert($1, $2, $3) AS result", [
      workspaceId,
      contents.data,
      whole(input.version),
    ]);
    return rows[0]!.result;
  });
}
