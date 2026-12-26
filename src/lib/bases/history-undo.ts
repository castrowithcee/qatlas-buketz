import type { PoolClient } from "pg";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import { instant } from "@/lib/tasks/sql";
import {
  deniedFor,
  fieldsOf,
  NUMBER,
  selectFields,
  type BaseHistoryField,
} from "./history-shared";
import { enqueueUndo } from "./history-undo-job";
import {
  planUndo,
  undoNextPart,
  type BaseUndoReason,
  type UndoRefusal,
  type UndoView,
} from "./history-undo-part";
import { nameUndo } from "./operation";
import { MAX_WRITTEN_ENTRIES } from "./rules";
import { unlessProtected, UUID, type Refused } from "./shared";

/**
 * Taking a line of the history of a base back, or one operation on it. Needs project.history and project.edit in the
 * base, which is not archived, and no token that only reads. What was created goes to the trash, what was deleted comes
 * back, and values get what they were before, unless somebody changed them since. An undo is an operation of its own in
 * the history, so it can be taken back as well.
 */

export type { BaseUndoReason } from "./history-undo-part";

/** Something that stays as it is. */
export type BaseUndoKept = {
  /** Null for entries that were deleted for good since the preview, of which nothing is known any more. */
  entry: {
    id: string;
    tableId: string;
    name: string | null;
    /** It is in the trash by now, or deleted for good. */
    deleted: boolean;
  } | null;
  /** Null for the whole entry, and for a field that was deleted for good. */
  field: BaseHistoryField | null;
  reason: BaseUndoReason;
};
/** How many reasons are told. */
export const MAX_UNDO_REASONS = 50;

type Counts = {
  /** Entries that the line or the operation is about. */
  total: number;
  /** Entries that get values or links back. */
  changed: number;
  /** Entries that go to the trash, because they were created. */
  trashed: number;
  restored: number;
  /** Entries of which something stays as it is, or all of it. They can be among the changed and restored ones. */
  kept: number;
  /** The first ones, at most MAX_UNDO_REASONS. */
  reasons: BaseUndoKept[];
};
export type BaseUndoPreview = Counts & {
  /** Passed on to undoBaseHistory, which leaves alone what came to the line later. */
  state: string;
};
export type BaseUndo = Counts & {
  id: string;
  lineId: string;
  /** Null when it is about the whole line. */
  operationId: string | null;
  /** stopped: whoever began it may not write there any more. What is done stays. */
  status: "running" | "done" | "stopped" | "failed";
  /** Of a stopped one. */
  reason: UndoRefusal | null;
  /** How many entries it is through with. The other numbers are those until now. */
  done: number;
  /** Its own line in the history of the base, null as long as it has changed nothing. */
  historyLineId: string | null;
  /** ISO 8601 in UTC. */
  createdAt: string;
};

/** What to take back. */
export type BaseUndoTarget = { lineId: string; operationId?: string };
type Refusal =
  | Refused
  /** no_line: there is no such line in the base any more, or no such operation on it. */
  | { status: "no_line" }
  /** A field that got another type keeps it. */
  | { status: "conversion" };

/** Finds the line, or tells why it cannot be taken back. */
async function findUndoable(
  client: PoolClient,
  baseId: string,
  { lineId, ...target }: BaseUndoTarget,
): Promise<Refusal | { status: "ok"; workspaceId: string; view: UndoView }> {
  const denied = await deniedFor(client, baseId);
  if (denied) return denied;
  const operationId = target.operationId ?? null;
  if (!UUID.test(lineId) || (operationId && !UUID.test(operationId))) {
    return { status: "no_line" };
  }
  const { rows } = await client.query<{
    refusal: UndoRefusal | null;
    workspaceId: string;
    kind: string | null;
    upTo: string | null;
    unfinished: string[] | null;
  }>(
    `SELECT app.base_undo_refusal(b.id) AS refusal, b.workspace_id AS "workspaceId", l.kind,
            v.up_to::text AS "upTo", v.unfinished::text[] AS unfinished
       FROM base b
       LEFT JOIN base_history_line l ON l.base_id = b.id AND l.id = $2
       LEFT JOIN LATERAL app.base_undo_view(l.id, $3) v ON l.id IS NOT NULL
      WHERE b.id = $1`,
    [baseId, lineId, operationId],
  );
  const { refusal, workspaceId, kind, upTo, unfinished } = rows[0]!;
  if (refusal) return { status: refusal };
  if (kind === "conversion") return { status: "conversion" };
  if (upTo === null) return { status: "no_line" };
  return {
    status: "ok",
    workspaceId,
    view: { lineId, operationId, upTo, unfinished: unfinished! },
  };
}

const stateSchema = z.tuple([
  z.string().regex(NUMBER),
  z.array(z.string().regex(/^\d{1,20}$/)).max(10_000),
  z.int().min(0),
]);
const toState = (view: UndoView, total: number) =>
  Buffer.from(JSON.stringify([view.upTo, view.unfinished, total])).toString(
    "base64url",
  );
function readState(state: string) {
  try {
    return stateSchema.parse(
      JSON.parse(Buffer.from(state, "base64url").toString("utf8")),
    );
  } catch {
    return null;
  }
}

/** How many entries an undo with this state is about, as far as it can be told. */
export const undoSize = (state: string) => readState(state)?.[2] ?? 1;

type NamedReason = {
  id: string;
  tableId: string;
  name: string | number | null;
  deleted: boolean;
  field: string | null;
  reason: BaseUndoReason;
};
async function nameReasons(
  client: PoolClient,
  baseId: string,
  reasons: NamedReason[],
): Promise<BaseUndoKept[]> {
  const known = await selectFields(
    client,
    baseId,
    reasons.flatMap(({ field }) => field ?? []),
  );
  return reasons.map(({ id, tableId, name, deleted, field, reason }) => ({
    entry: {
      id,
      tableId,
      name: name === null ? null : String(name),
      deleted,
    },
    field: (field && fieldsOf(known, [field])[0]) || null,
    reason,
  }));
}

export type PreviewBaseUndoResult =
  { status: "ok"; preview: BaseUndoPreview } | Refusal;

/** What taking back would do now. Changes nothing. */
export function previewBaseUndo(
  actor: Actor,
  baseId: string,
  target: BaseUndoTarget,
): Promise<PreviewBaseUndoResult> {
  return withActingAccount<PreviewBaseUndoResult>(actor, async (client) => {
    const found = await findUndoable(client, baseId, target);
    if (found.status !== "ok") return found;
    const { view, workspaceId } = found;
    const { rows: entries } = await client.query<{
      id: string;
      tableId: string;
    }>(
      `SELECT entry_id AS id, table_id AS "tableId" FROM app.base_undo_targets($1, $2, $3::bigint) ORDER BY n`,
      [view.lineId, view.operationId, view.upTo],
    );
    const counts = { changed: 0, trashed: 0, restored: 0, kept: 0 };
    const reasons: NamedReason[] = [];
    for (const some of Map.groupBy(entries, (one) => one.tableId).values()) {
      for (let at = 0; at < some.length; at += MAX_WRITTEN_ENTRIES) {
        const plans = await planUndo(
          client,
          workspaceId,
          view,
          some.slice(at, at + MAX_WRITTEN_ENTRIES).map(({ id }) => id),
        );
        for (const { id, tableId, name, deleted, kept, ...plan } of plans) {
          if (plan.step) {
            counts[plan.step === "trash" ? "trashed" : "restored"]++;
          } else if (
            plan.mirrored ||
            plan.description ||
            [plan.values, plan.links, plan.files].some(
              (fields) => Object.keys(fields).length > 0,
            )
          ) {
            counts.changed++;
          }
          if (kept.length > 0) counts.kept++;
          for (const { field, reason } of kept) {
            if (reasons.length === MAX_UNDO_REASONS) break;
            reasons.push({ id, tableId, name, deleted, field, reason });
          }
        }
      }
    }
    return {
      status: "ok",
      preview: {
        state: toState(view, entries.length),
        total: entries.length,
        ...counts,
        reasons: await nameReasons(client, baseId, reasons),
      },
    };
  });
}

async function selectUndo(
  client: PoolClient,
  baseId: string,
  undoId: string,
): Promise<BaseUndo | null> {
  const { rows } = await client.query<
    Omit<BaseUndo, "reasons"> & { gone: number; found: NamedReason[] }
  >(
    `SELECT u.id, u.line_id AS "lineId", u.operation_id AS "operationId", u.status, u.reason, u.gone,
            p.total, p.done, p.kept, p.reasons AS found, ${instant("u.created_at")} AS "createdAt",
            h.changed, h.trashed, h.restored, h."historyLineId"
       FROM base_undo u
      CROSS JOIN LATERAL app.base_undo_progress(u.id, $3) p
      CROSS JOIN LATERAL (
        SELECT COALESCE(sum(x.changed), 0)::integer AS changed, COALESCE(sum(x.deleted), 0)::integer AS trashed,
               COALESCE(sum(x.restored), 0)::integer AS restored, min(x.line_id::text) AS "historyLineId"
          FROM base_history_part x WHERE x.operation_id = u.id AND x.base_id = u.base_id) h
      WHERE u.id = $1 AND u.base_id = $2`,
    [undoId, baseId, MAX_UNDO_REASONS],
  );
  if (!rows[0]) return null;
  const { gone, found, ...undo } = rows[0];
  const reasons = await nameReasons(client, baseId, found);
  if (gone > 0) reasons.unshift({ entry: null, field: null, reason: "gone" });
  return { ...undo, reasons: reasons.slice(0, MAX_UNDO_REASONS) };
}

export type UndoBaseHistoryResult =
  | { status: "ok"; undo: BaseUndo }
  /** Not the one of a preview. */
  | { status: "invalid_state" }
  | Refusal;

/**
 * Takes back what a preview has shown, as far as that is still possible. Up to MAX_WRITTEN_ENTRIES entries at once, and
 * otherwise by a job of the worker: getBaseUndo tells how far it is. Asked for again, it finds nothing left to do, or
 * returns the undo that still runs.
 */
export function undoBaseHistory(
  actor: Actor,
  baseId: string,
  { state, ...target }: BaseUndoTarget & { state: string },
): Promise<UndoBaseHistoryResult> {
  const undo = withSharedTransaction<UndoBaseHistoryResult>(
    actor,
    async (client) => {
      const found = await findUndoable(client, baseId, target);
      if (found.status !== "ok") return found;
      const read = readState(state);
      if (!read) return { status: "invalid_state" };
      const [upTo, unfinished, known] = read;
      const { view } = found;
      const { rows } = await client.query<{ id: string; total: number | null }>(
        "SELECT id, total FROM app.begin_base_undo($1, $2, $3::bigint, $4::xid8[], $5)",
        [view.lineId, view.operationId, upTo, unfinished, known],
      );
      const { id, total } = rows[0]!;
      if (total !== null) {
        if (total > MAX_WRITTEN_ENTRIES) {
          await enqueueUndo(client, actor, id);
        } else {
          await nameUndo(client, id, view);
          await client.query("SELECT app.hold_base_undo($1, NULL)", [id]);
          while (await undoNextPart(client, actor, id));
        }
      }
      return { status: "ok", undo: (await selectUndo(client, baseId, id))! };
    },
  );
  return unlessProtected(undo);
}

/** An undo and how far it is, for who may see the history of the base. It can be asked for during 30 days. */
export function getBaseUndo(
  actor: Actor,
  baseId: string,
  undoId: string,
): Promise<{ status: "ok"; undo: BaseUndo | null } | Refused> {
  return withActingAccount<{ status: "ok"; undo: BaseUndo | null } | Refused>(
    actor,
    async (client) => {
      const denied = await deniedFor(client, baseId);
      if (denied) return denied;
      return {
        status: "ok",
        undo: UUID.test(undoId)
          ? await selectUndo(client, baseId, undoId)
          : null,
      };
    },
  );
}

/**
 * The undos of a base that the worker still runs, and those of one day that it ran, the latest first. So that whoever
 * comes back to the history learns how they went. Small ones are done with their request and are not among them.
 */
export function listBaseUndos(
  actor: Actor,
  baseId: string,
): Promise<{ status: "ok"; items: BaseUndo[] } | Refused> {
  return withActingAccount<{ status: "ok"; items: BaseUndo[] } | Refused>(
    actor,
    async (client) => {
      const denied = await deniedFor(client, baseId);
      if (denied) return denied;
      const { rows } = await client.query<{ id: string }>(
        `SELECT u.id FROM base_undo u
          CROSS JOIN LATERAL app.base_undo_progress(u.id, 0) p
          WHERE u.base_id = $1
            AND (u.status = 'running' OR p.total > $2 AND u.created_at > now() - interval '1 day')
          ORDER BY u.created_at DESC LIMIT 5`,
        [baseId, MAX_WRITTEN_ENTRIES],
      );
      const items: BaseUndo[] = [];
      for (const { id } of rows) {
        items.push((await selectUndo(client, baseId, id))!);
      }
      return { status: "ok", items };
    },
  );
}
