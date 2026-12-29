import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { instant, personSql } from "@/lib/tasks/sql";

export * from "./access";
export * from "./copy";
export * from "./copy-table";
export * from "./log";
export * from "./read";
export * from "./read-bases";
export * from "./rules";
export * from "./settings";

/**
 * Looking into the personal area of a member who is out for long. It takes the workspace permission
 * personal.inspect, a reason and a confirmed TOTP, never a token and nobody who runs the instance. The
 * database decides all of it and writes the log (app.start_inspection, app.answer_inspection,
 * app.end_inspection): the runtime role cannot write these tables. Reading goes through withInspection.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type InspectionDenied =
  | "not_found"
  | "forbidden"
  /** The role gives the right, but it never counts for somebody who runs the instance. */
  | "instance_admin"
  | "totp_required";

/** Why the actor may not look into personal areas of the workspace, null when it may. */
export function inspectionDenied(
  actor: Actor,
  workspaceId: string,
): Promise<InspectionDenied | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve("not_found");
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ denied: InspectionDenied | null }>(
      "SELECT app.inspection_refusal($1) AS denied",
      [workspaceId],
    );
    return rows[0]!.denied;
  });
}

type Person = { id: string; name: string };
export type MemberToInspect = Person & {
  /** When the member left the workspace, whose area is still there. Null for a member of today. */
  leftAt: string | null;
};

/** Who may agree to an inspection of the member when the actor asks for it, by name. */
export function listInspectionApprovers(
  actor: Actor,
  workspaceId: string,
  memberId: string,
): Promise<Person[]> {
  if (!UUID.test(workspaceId) || !UUID.test(memberId)) {
    return Promise.resolve([]);
  }
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<Person>(
      `SELECT u.id, u.name FROM auth_user u
        WHERE u.id IN (SELECT app.inspection_approvers($1, $2)) ORDER BY lower(u.name), u.id`,
      [workspaceId, memberId],
    );
    return rows;
  });
}

/**
 * Everybody whose area the actor may ask for, by name: every other member, also one without an area,
 * which only the answer to startInspection tells, and those who have left one behind. Empty without the
 * right.
 */
export function listMembersToInspect(
  actor: Actor,
  workspaceId: string,
): Promise<MemberToInspect[]> {
  if (!UUID.test(workspaceId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<MemberToInspect>(
      `SELECT o.id, o.name, ${instant("o.left_at")} AS "leftAt"
         FROM (SELECT u.id, u.name, NULL::timestamptz AS left_at
                 FROM workspace_member m JOIN auth_user u ON u.id = m.user_id
                WHERE m.workspace_id = $1 AND m.user_id <> app.acting_account() AND NOT u.is_agent
               UNION ALL
               SELECT d.member_id, COALESCE(u.name, 'Gelöschtes Konto'), d.left_at
                 FROM personal_departure d LEFT JOIN auth_user u ON u.id = d.member_id
                WHERE d.workspace_id = $1 AND d.purge_started_at IS NULL) o
        WHERE $1 IN (SELECT app.workspaces_to_inspect())
        ORDER BY lower(o.name), o.left_at, o.id`,
      [workspaceId],
    );
    return rows;
  });
}

export type StartInspectionResult =
  /** requested: somebody else has to agree first. */
  | { status: "open" | "requested" | "already_running"; id: string }
  | {
      status:
        | InspectionDenied
        /** The workspace lets nobody in. */
        | "access_off"
        | "own_area"
        | "invalid_reason"
        | "invalid_end"
        /** Nobody of the workspace, now or before, with a personal area that is still there. */
        | "nothing_to_inspect"
        /** The workspace wants a second person and there is none. */
        | "no_approver"
        | "invalid_approver";
    };

export function startInspection(
  actor: Actor,
  workspaceId: string,
  input: {
    memberId: string;
    reason: string;
    /** Null: until it is ended. */
    until: Date | null;
    /** Who is asked. Null: anybody who may. Without a second person it is ignored. */
    approverId?: string | null;
  },
): Promise<StartInspectionResult> {
  const { memberId, reason, until, approverId = null } = input;
  if (!UUID.test(workspaceId)) return Promise.resolve({ status: "not_found" });
  if (!UUID.test(memberId)) {
    return Promise.resolve({ status: "nothing_to_inspect" });
  }
  if (approverId !== null && !UUID.test(approverId)) {
    return Promise.resolve({ status: "invalid_approver" });
  }
  if (until && Number.isNaN(until.getTime())) {
    return Promise.resolve({ status: "invalid_end" });
  }
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ result: StartInspectionResult }>(
      "SELECT app.start_inspection($1, $2, $3, $4, $5) AS result",
      [workspaceId, memberId, reason, until?.toISOString() ?? null, approverId],
    );
    return rows[0]!.result;
  });
}

async function outcome<Status extends string>(
  actor: Actor,
  inspectionId: string,
  sql: string,
  values: unknown[] = [],
): Promise<{ status: Status | "not_found" }> {
  if (!UUID.test(inspectionId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ status: Status }>(
      `SELECT ${sql} AS status`,
      [inspectionId, ...values],
    );
    return { status: rows[0]!.status };
  });
}

/** Agrees to a request or declines it. Neither who asked nor the member may, only the named one if there is one. */
export const answerInspection = (
  actor: Actor,
  inspectionId: string,
  agree: boolean,
) =>
  outcome<
    | "open"
    | "declined"
    | "not_yours"
    /** Answered, withdrawn or over by now. */
    | "not_requested"
    | InspectionDenied
  >(actor, inspectionId, "app.answer_inspection($1, $2)", [agree]);

/** Ends an open inspection, also that of somebody else, or takes back a request of the actor. */
export const endInspection = (actor: Actor, inspectionId: string) =>
  outcome<"ended" | "withdrawn" | "already_closed" | "not_yours">(
    actor,
    inspectionId,
    "app.end_inspection($1)",
  );

export type Inspection = {
  id: string;
  state: "requested" | "open";
  member: Person | null;
  /** Who looks into the area, or wants to. */
  account: Person | null;
  /** Who is asked, null for anybody who may. Once it is open, who agreed. */
  approver: Person | null;
  reason: string;
  requestedAt: string;
  openedAt: string | null;
  /** Null: until it is ended. */
  endsAt: string | null;
  own: boolean;
  /** Whether the actor may agree or decline. */
  canAnswer: boolean;
};

/**
 * What is open or waits for a second person, the newest first, for everybody with the right. What is
 * about the actor itself only shows once it was told. Empty for everybody else.
 */
export function listInspections(
  actor: Actor,
  workspaceId: string,
): Promise<Inspection[]> {
  if (!UUID.test(workspaceId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<Inspection>(
      `SELECT i.id, i.state, ${personSql("i.member_id")} AS member, ${personSql("i.account_id")} AS account,
              ${personSql("i.approver_id")} AS approver, i.reason, ${instant("i.created_at")} AS "requestedAt",
              ${instant("i.opened_at")} AS "openedAt", ${instant("i.ends_at")} AS "endsAt",
              i.account_id = app.acting_account() AS own,
              i.state = 'requested' AND i.account_id <> app.acting_account()
                AND COALESCE(i.approver_id, app.acting_account()) = app.acting_account() AS "canAnswer"
         FROM inspection i
        WHERE i.workspace_id = $1 AND i.closed_at IS NULL AND (i.ends_at IS NULL OR i.ends_at > now())
          AND i.workspace_id IN (SELECT app.workspaces_to_inspect())
        ORDER BY i.created_at DESC, i.id`,
      [workspaceId],
    );
    return rows;
  });
}
