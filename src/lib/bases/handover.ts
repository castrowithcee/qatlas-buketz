import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  CHOICE_SQL,
  choiceValues,
  lockValues,
  selectHandoverPlan,
  selectHandoverReaders,
  type HandoverChoice,
  type HandoverReaders,
  type HandoverRefusal,
} from "@/lib/places/handover";
import { PRIVATE_PLACES } from "@/lib/places/private";
import { ENTRY_COUNT_SQL, UUID } from "./shared";

/**
 * Handing over own bases to the team, for good, by the rules for own projects in
 * src/lib/projects/handover.ts: ids, tables, entries, links, formulas, comments, the files of the base,
 * versions and members stay. Of what a link, a lookup, a formula or a file leads to in another personal
 * place, others learn as before that something is hidden.
 */

type PreviewedBase = {
  id: string;
  name: string;
  /** What goes along, as far as it is not in the trash. */
  tables: number;
  entries: number;
  files: number;
};

export type BaseHandoverPreview =
  | (HandoverReaders & {
      status: "ok";
      bases: PreviewedBase[];
      /**
       * What leads into a personal place that the actor sees and that stays one. Whoever does not see
       * that place only learns that something is hidden there.
       */
      staysPrivate: {
        /** Fields that link into a base there or read from one, which have no value for the others. */
        fields: {
          id: string;
          name: string;
          baseId: string;
          tableId: string;
          tableName: string;
        }[];
        /** Single links of entries, those of the fields included. */
        links: number;
        /** Files at entries and in their fields. */
        files: number;
      };
      /** Of apps over the bases, also of those in the trash. All of them end. */
      endingAppAccess: number;
    })
  | HandoverRefusal;

async function selectContents(
  client: PoolClient,
  baseIds: string[],
): Promise<PreviewedBase[]> {
  const { rows } = await client.query<PreviewedBase>(
    `SELECT b.id, b.name,
            (SELECT count(*)::integer FROM base_table bt WHERE bt.base_id = b.id) AS tables,
            (SELECT COALESCE(sum(${ENTRY_COUNT_SQL}), 0)::integer FROM base_table bt WHERE bt.base_id = b.id) AS entries,
            (SELECT count(*)::integer FROM file f WHERE f.place_id = b.id AND f.deleted_at IS NULL) AS files
       FROM base b WHERE b.id = ANY ($1::uuid[]) ORDER BY lower(b.name), b.id`,
    [baseIds],
  );
  return rows;
}

async function selectStaysPrivate(client: PoolClient, baseIds: string[]) {
  // Row level security leaves out what the actor does not see.
  const fields = await client.query<{
    id: string;
    name: string;
    baseId: string;
    tableId: string;
    tableName: string;
  }>(
    `WITH staying AS MATERIALIZED (
       SELECT p.id FROM (${PRIVATE_PLACES}) p WHERE p.id <> ALL ($1::uuid[]))
     SELECT bf.id, bf.name, bf.base_id AS "baseId", bt.id AS "tableId", bt.name AS "tableName"
       FROM base_field bf JOIN base_table bt ON bt.id = bf.table_id
      WHERE bf.base_id = ANY ($1::uuid[]) AND CASE bf.type
        WHEN 'link' THEN EXISTS (
          SELECT 1 FROM base_link l
           WHERE l.field_id = bf.id AND l.target_base_id IN (SELECT s.id FROM staying s)
              OR l.target_field_id = bf.id AND l.base_id IN (SELECT s.id FROM staying s))
        WHEN 'lookup' THEN EXISTS (
          SELECT 1 FROM base_lookup k
           WHERE k.field_id = bf.id AND k.target_base_id IN (SELECT s.id FROM staying s))
        WHEN 'formula' THEN EXISTS (
          SELECT 1 FROM base_formula m
           WHERE m.field_id = bf.id AND m.bases && ARRAY(SELECT s.id FROM staying s))
        ELSE false END
      ORDER BY bf.base_id, bt.position, bt.id, bf.position, bf.id`,
    [baseIds],
  );
  const { rows } = await client.query<{ links: number; files: number }>(
    "SELECT links, files FROM app.handover_private_links($1::uuid[])",
    [baseIds],
  );
  return { fields: fields.rows, ...rows[0]! };
}

async function countAppAccess(
  client: PoolClient,
  baseIds: string[],
): Promise<number> {
  const { rows } = await client.query<{ total: number }>(
    "SELECT count(*)::integer AS total FROM base_app_access WHERE base_id = ANY ($1::uuid[])",
    [baseIds],
  );
  return rows[0]!.total;
}

/** What handing over the bases together would do. Refused like the handover, changes nothing. */
export function previewBaseHandover(
  actor: Actor,
  workspaceId: string,
  baseIds: string[],
  choice: HandoverChoice,
): Promise<BaseHandoverPreview> {
  if (!UUID.test(workspaceId)) return Promise.resolve({ status: "not_found" });
  const bases = baseIds.map((id) => ({ id }));
  return withActingAccount<BaseHandoverPreview>(actor, async (client) => {
    const plan = await selectHandoverPlan(
      client,
      actor,
      workspaceId,
      "base",
      bases,
      choice,
    );
    if (plan.status !== "ok") return plan;
    return {
      status: "ok",
      bases: await selectContents(client, plan.placeIds),
      ...(await selectHandoverReaders(client, plan)),
      staysPrivate: await selectStaysPrivate(client, plan.placeIds),
      endingAppAccess: await countAppAccess(client, plan.placeIds),
    };
  });
}

export type BaseHandoverResult =
  | {
      status: "handed_over";
      /** visible: whether the actor still sees it. */
      bases: { id: string; name: string; visible: boolean }[];
    }
  | HandoverRefusal;

/**
 * Hands over the bases, all or none. Without bases.create the actor has to name somebody who has it, and
 * cannot be a manager themselves.
 */
export function handOverBases(
  actor: Actor,
  workspaceId: string,
  bases: { id: string; version: number }[],
  choice: HandoverChoice,
): Promise<BaseHandoverResult> {
  if (!UUID.test(workspaceId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount<BaseHandoverResult>(actor, async (client) => {
    await client.query(
      "SELECT app.lock_base_handover($1::uuid[], $2::uuid[], $3::uuid)",
      lockValues(bases, choice),
    );
    // After the locks: what has changed until then counts.
    const plan = await selectHandoverPlan(
      client,
      actor,
      workspaceId,
      "base",
      bases,
      choice,
    );
    if (plan.status !== "ok") return plan;
    const select = async () => {
      const { rows } = await client.query<{ id: string; name: string }>(
        "SELECT id, name FROM base WHERE id = ANY ($1::uuid[]) ORDER BY lower(name), id",
        [plan.placeIds],
      );
      return rows;
    };
    const before = await select();
    await client.query(
      `SELECT app.hand_over_bases($4::uuid[], ${CHOICE_SQL})`,
      [...choiceValues(plan), plan.placeIds],
    );
    const seen = new Set((await select()).map(({ id }) => id));
    return {
      status: "handed_over",
      bases: before.map((it) => ({ ...it, visible: seen.has(it.id) })),
    };
  });
}
