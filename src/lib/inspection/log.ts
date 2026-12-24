import type { Actor } from "@/lib/auth/actor";
import { entryNameSql } from "@/lib/bases/trash";
import { withActingAccount } from "@/lib/db";
import { instant, personSql } from "@/lib/tasks/sql";
import type { InspectedKind, InspectionRules } from "./rules";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type InspectionEventKind =
  | "requested"
  | "approved"
  | "declined"
  | "withdrawn"
  | "opened"
  | "object_opened"
  | "copied"
  | "ended"
  /** Counts at once. */
  | "rule_changed"
  /** Counts from appliesAt on. */
  | "rule_loosened"
  /** A loosened one was taken back before it counted. oldValue is what it would have been. */
  | "rule_kept"
  /** The owner of an area has left the workspace. appliesAt is when it will be deleted, as in the next two. */
  | "departed"
  /** An owner of the workspace gave the area more time. */
  | "departure_extended"
  /** The owners of the workspace were told. */
  | "deletion_announced"
  /** The member is back in the workspace and has the area again. */
  | "returned"
  /** Together with everything in it. */
  | "area_deleted";
export type InspectionEndReason =
  | "by_account"
  | "by_other"
  | "expired"
  | "setting_off"
  | "area_gone"
  | "membership_ended"
  | "right_lost"
  | "instance_admin"
  | "account_locked";

type Person = { id: string; name: string };

export type InspectionLogEntry = {
  id: string;
  /** ISO 8601 in UTC, like every time here. */
  at: string;
  kind: InspectionEventKind;
  /** Who did it, null for what happened by itself. */
  account: Person | null;
  /** Whose area it is about without an inspection, from the departure of the member on. */
  member: Person | null;
  /** Null for a changed rule and with member. */
  inspection: {
    id: string;
    member: Person;
    account: Person;
    reason: string;
    openedAt: string | null;
    endsAt: string | null;
    closedAt: string | null;
  } | null;
  /** What was opened or copied. Id and title only for whoever sees it, everybody else learns the kind. */
  object: {
    kind: InspectedKind;
    id: string | null;
    title: string | null;
  } | null;
  /** Where a copy went. Null for the member, who only learns that there is one. */
  target: { id: string; name: string | null } | null;
  endReason: InspectionEndReason | null;
  /** departure_days: how long an area stays after its owner has left. */
  rule: keyof InspectionRules | "departure_days" | null;
  /** Both null for the notice. */
  oldValue: string | null;
  newValue: string | null;
  appliesAt: string | null;
};

/** What is written there outlives the account. */
const person = (id: string) =>
  `COALESCE(${personSql(id)}, json_build_object('id', ${id}, 'name', 'Gelöschtes Konto'))`;
const TITLE = `CASE e.object_kind
    WHEN 'area' THEN (SELECT app.personal_name(x.id) FROM personal x WHERE x.id = e.object_id)
    WHEN 'project' THEN (SELECT x.name FROM project x WHERE x.id = e.object_id)
    WHEN 'page' THEN (SELECT x.title FROM page x WHERE x.id = e.object_id)
    WHEN 'task' THEN (SELECT x.title FROM task x WHERE x.id = e.object_id AND x.deleted_at IS NULL)
    WHEN 'board' THEN (SELECT x.name FROM board x WHERE x.id = e.object_id AND x.deleted_at IS NULL)
    WHEN 'file' THEN (SELECT x.name FROM file x WHERE x.id = e.object_id)
    WHEN 'base' THEN (SELECT x.name FROM base x WHERE x.id = e.object_id)
    WHEN 'base_table' THEN (SELECT x.name FROM base_table x WHERE x.id = e.object_id)
    WHEN 'base_entry' THEN (
      SELECT COALESCE(${entryNameSql("x", "x.table_id")}, 'Ohne Namen') FROM base_entry x WHERE x.id = e.object_id) END`;

/**
 * The log of a workspace, the newest first. mine: only what is about the area of the actor, once it was
 * told, for every member. Otherwise everything the actor may see, for whoever has the right. Row level
 * security decides both, and resolves a title only for whoever sees the object. Null when the actor
 * may not ask, and for a token.
 */
export function listInspectionLog(
  actor: Actor,
  workspaceId: string,
  input: {
    mine?: boolean;
    /** Only this one. */
    inspectionId?: string;
    limit: number;
    /** What next was on the page before. */
    after: string | null;
  },
): Promise<{ items: InspectionLogEntry[]; next: string | null } | null> {
  const { mine = false, inspectionId = null, limit, after } = input;
  if (
    !UUID.test(workspaceId) ||
    (inspectionId !== null && !UUID.test(inspectionId)) ||
    (after !== null && !/^\d{1,18}$/.test(after))
  ) {
    return Promise.resolve(null);
  }
  return withActingAccount(actor, async (client) => {
    const { rows: access } = await client.query<{
      member: boolean;
      right: boolean;
    }>(
      `SELECT $1 IN (SELECT app.workspaces_in_person()) AS member,
              $1 IN (SELECT app.workspaces_to_inspect()) AS right`,
      [workspaceId],
    );
    const { member, right } = access[0]!;
    if (!(mine ? member : right)) return null;
    const { rows } = await client.query<InspectionLogEntry & { seq: string }>(
      `SELECT e.seq::text, e.id, ${instant("e.at")} AS at, e.kind,
              CASE WHEN e.account_id IS NOT NULL THEN ${person("e.account_id")} END AS account,
              CASE WHEN e.member_id IS NOT NULL THEN ${person("e.member_id")} END AS member,
              CASE WHEN i.id IS NOT NULL THEN json_build_object('id', i.id, 'member', ${person("i.member_id")},
                'account', ${person("i.account_id")}, 'reason', i.reason, 'openedAt', ${instant("i.opened_at")},
                'endsAt', ${instant("i.ends_at")}, 'closedAt', ${instant("i.closed_at")}) END AS inspection,
              CASE WHEN e.object_id IS NOT NULL THEN json_build_object('kind', e.object_kind,
                'id', CASE WHEN t.title IS NOT NULL THEN e.object_id END, 'title', t.title) END AS object,
              CASE WHEN e.target_id IS NOT NULL AND $6 THEN json_build_object('id', e.target_id, 'name', COALESCE(
                (SELECT x.name FROM project x WHERE x.id = e.target_id),
                (SELECT x.name FROM teamspace x WHERE x.id = e.target_id),
                (SELECT x.name FROM base x WHERE x.id = e.target_id))) END AS target,
              e.end_reason AS "endReason", e.rule, e.old_value AS "oldValue", e.new_value AS "newValue",
              ${instant("e.applies_at")} AS "appliesAt"
         FROM inspection_event e
         LEFT JOIN inspection i ON i.id = e.inspection_id
        CROSS JOIN LATERAL (SELECT ${TITLE} AS title) t
        WHERE e.workspace_id = $1 AND ($2::uuid IS NULL OR e.inspection_id = $2)
          AND ($3::bigint IS NULL OR e.seq < $3)
          AND (NOT $4 OR COALESCE(e.member_id, i.member_id) = app.acting_account())
        ORDER BY e.seq DESC LIMIT $5`,
      [workspaceId, inspectionId, after, mine, limit + 1, right],
    );
    const page = rows.slice(0, limit);
    return {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      items: page.map(({ seq, ...entry }) => entry),
      next: rows.length > limit ? page.at(-1)!.seq : null,
    };
  });
}
