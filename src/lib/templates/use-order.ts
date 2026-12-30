import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount, withSharedTransaction } from "@/lib/db";
import { StorageLimitError } from "@/lib/db/storage-limit";
import { discardCopies } from "@/lib/files";
import { withTemplateFiles } from "@/lib/files/in-template";
import { enqueue } from "@/lib/jobs";
import { instant } from "@/lib/tasks/sql";
import { countParts, type BuiltIn } from "./built-in";
import { findBuiltIn } from "./built-in/lookup";
import { TEMPLATE_FORMAT_VERSION } from "./parts";
import {
  TEMPLATE_USE_FAILURES,
  type PlaceTemplateKind,
  type TemplateUseFailure,
} from "./rules";
import { UUID } from "./shared";
import { copiesOf } from "./use";
import {
  checkPlaceUse,
  createPlace,
  normalizePlaceName,
  preparePlace,
  type CreatedPlace,
  type PlaceChoice,
  type PlaceUseRefusal,
} from "./use-place";

/**
 * Orders for a project, teamspace or base of a large template, which the worker makes with the rights that whoever asked for
 * it has by then. The place, the end of the order and nothing in between are one transaction, so that a repeated
 * attempt makes nothing twice.
 */

export const TEMPLATE_USE_JOB = "templates.use";
const ATTEMPTS = 3;

export type TemplateUse = {
  id: string;
  workspaceId: string;
  templateId: string;
  kind: PlaceTemplateKind;
  /** Of the new place. */
  name: string;
  /** Whether it goes into the personal area of whoever asked for it. */
  personal: boolean;
  status: "pending" | "done" | "failed";
  /** Only of a failed one. */
  reason: TemplateUseFailure | null;
  /** Only of one that is done. */
  result: Omit<CreatedPlace, "status" | "kind"> | null;
  createdAt: string;
  finishedAt: string | null;
};

const COLUMNS = `id, workspace_id AS "workspaceId", template_id AS "templateId", kind, name, personal, status, reason, result,
  ${instant("created_at")} AS "createdAt", ${instant("finished_at")} AS "finishedAt"`;

/**
 * What a request makes itself: each of these shares takes about a second. A task is a row of a few statements for
 * all, a page or board is converted and stored with some twenty statements of its own, as is a field, view or app of a
 * base, a file is copied, and an entry is written, linked and calculated.
 */
const SHARE = {
  ...{ tasks: 200, contents: 20, fields: 20, entries: 500, files: 20 },
  bytes: 50 * 1024 * 1024,
};
const MOST_SHARES = 3;
type Size = Record<keyof typeof SHARE, number>;

async function isLarge(
  client: PoolClient,
  templateId: string,
): Promise<boolean> {
  const builtIn = await findBuiltIn(client, templateId);
  const size = builtIn
    ? sizeOf(builtIn.template)
    : await selectSize(client, templateId);
  const shares = (Object.keys(SHARE) as (keyof typeof SHARE)[]).reduce(
    (sum, key) => sum + size[key] / SHARE[key],
    0,
  );
  return shares > MOST_SHARES;
}

function sizeOf(template: BuiltIn): Size {
  const { parts, tasks, fields, apps, entries } = countParts(template);
  const contents = parts + apps;
  return { tasks, contents, fields, entries, files: 0, bytes: 0 };
}

async function selectSize(
  client: PoolClient,
  templateId: string,
): Promise<Size> {
  const { rows } = await withTemplateFiles(client, () =>
    client.query<Size>(
      `SELECT (SELECT count(*)::integer FROM template_part WHERE template_id = $1 AND kind = 'task') AS tasks,
              (SELECT count(*)::integer FROM template_part WHERE template_id = $1 AND kind IN ('page', 'board', 'base_app')) AS contents,
              (SELECT COALESCE(sum(json_array_length(t -> 'fields') + json_array_length(t -> 'views')), 0)::integer
                 FROM template_part p CROSS JOIN LATERAL json_array_elements(p.content -> 'tables') t
                WHERE p.template_id = $1 AND p.kind = 'base' AND p.format <= $2) AS fields,
              (SELECT COALESCE(sum((details ->> 'count')::integer), 0)::integer
                 FROM template_part WHERE template_id = $1 AND kind = 'base_entries') AS entries,
              count(f.id)::integer AS files, COALESCE(sum(v.size), 0)::double precision AS bytes
         FROM file f JOIN file_version v ON v.file_id = f.id AND v.number = f.version WHERE f.template_id = $1`,
      [templateId, TEMPLATE_FORMAT_VERSION],
    ),
  );
  return rows[0]!;
}

/** Whether a request may make the place or has to order it. */
export function chooseUse(
  actor: Actor,
  templateId: string,
  name: string,
  choice?: PlaceChoice,
): Promise<{ status: "small" } | { status: "large" } | PlaceUseRefusal> {
  return withActingAccount(actor, async (client) => {
    const may = await checkPlaceUse(client, templateId, choice);
    if (may.status !== "ok") return may;
    if (!normalizePlaceName(may.kind, name)) {
      return { status: "invalid_name" as const };
    }
    return (await isLarge(client, templateId))
      ? { status: "large" as const }
      : { status: "small" as const };
  });
}

export function orderPlace(
  actor: Actor,
  templateId: string,
  rawName: string,
  choice?: PlaceChoice,
): Promise<{ status: "ordered"; use: TemplateUse } | PlaceUseRefusal> {
  return withActingAccount(actor, async (client) => {
    const may = await checkPlaceUse(client, templateId, choice);
    if (may.status !== "ok") return may;
    const name = normalizePlaceName(may.kind, rawName);
    if (!name) return { status: "invalid_name" as const };
    const { rows } = await client.query<TemplateUse>(
      `INSERT INTO template_use (workspace_id, template_id, kind, name, personal, created_by, created_by_token)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNS}`,
      [
        ...[may.workspaceId, templateId, may.kind, name],
        choice?.personal ?? false,
        ...[actor.accountId, actor.tokenId ?? null],
      ],
    );
    const use = rows[0]!;
    const { accountId, tokenId } = actor;
    const payload: Order = { actor: { accountId, tokenId }, useId: use.id };
    const options = { maxAttempts: ATTEMPTS, client };
    await enqueue(TEMPLATE_USE_JOB, payload, options);
    return { status: "ordered" as const, use };
  });
}

/** Null for everybody but whoever asked for it, with the same token. */
export function getTemplateUse(
  actor: Actor,
  useId: string,
): Promise<TemplateUse | null> {
  if (!UUID.test(useId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<TemplateUse>(
      `SELECT ${COLUMNS} FROM template_use WHERE id = $1`,
      [useId],
    );
    return rows[0] ?? null;
  });
}

type Order = { actor: Actor; useId: string };

const failWith = (
  { actor, useId }: Order,
  reason: TemplateUseFailure,
): Promise<void> =>
  withActingAccount(actor, async (client) => {
    await client.query(
      `UPDATE template_use SET status = 'failed', reason = $2, finished_at = now()
        WHERE id = $1 AND status = 'pending'`,
      [useId, reason],
    );
  });

const reasonOf = ({ status }: PlaceUseRefusal): TemplateUseFailure =>
  TEMPLATE_USE_FAILURES.find((reason) => reason === status) ?? "internal";

/** One attempt. An order whose token has ended is not found, and app.clean_template_uses ends it later. */
export async function runTemplateUse(
  payload: unknown,
  lastAttempt: boolean,
): Promise<void> {
  const order = payload as Order;
  const { actor, useId } = order;
  const use = await getTemplateUse(actor, useId);
  if (use?.status !== "pending") return;
  try {
    const refusal = await makePlace(order, use);
    if (!refusal) return;
    // The storage may be back by the next attempt.
    if (refusal.status === "copy_failed" && !lastAttempt) {
      throw new Error("The files of a template were not copied");
    }
    await failWith(order, reasonOf(refusal));
  } catch (error) {
    if (error instanceof StorageLimitError) {
      return failWith(order, "storage_limit_reached");
    }
    if (lastAttempt) await failWith(order, "internal");
    throw error;
  }
}

/** Null when the place is there, whichever attempt has made it. */
async function makePlace(
  { actor, useId }: Order,
  { templateId, name, personal }: TemplateUse,
): Promise<PlaceUseRefusal | null> {
  const prepared = await preparePlace(actor, templateId, name, {
    personal,
  });
  if (prepared.status !== "prepared") return prepared;
  try {
    return await withSharedTransaction(actor, async (client) => {
      // Another attempt that is taken for dead may still be at it. Without the lock first: with a token that has
      // ended meanwhile the transaction may not even lock nothing.
      const pending =
        "SELECT 1 FROM template_use WHERE id = $1 AND status = 'pending'";
      if (!(await client.query(pending, [useId])).rows[0]) return null;
      const held = await client.query(`${pending} FOR UPDATE`, [useId]);
      if (!held.rows[0]) return null;
      const created = await createPlace(actor, prepared);
      if (created.status !== "created") return created;
      const { id, tasks, pages, files, entries, omitted } = created;
      await client.query(
        `UPDATE template_use SET status = 'done', result = $2::jsonb, finished_at = clock_timestamp() WHERE id = $1`,
        [useId, JSON.stringify({ id, tasks, pages, files, entries, omitted })],
      );
      return null;
    });
  } finally {
    await discardCopies(actor, copiesOf(prepared));
  }
}

export async function cleanUpTemplateUses(): Promise<void> {
  await query("SELECT app.clean_template_uses()", []);
}
