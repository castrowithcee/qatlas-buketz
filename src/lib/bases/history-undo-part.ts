import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import type { FieldValues } from "@/lib/fields/values";
import { withoutMentions } from "@/lib/notifications/text-mentions";
import {
  REFUSALS,
  refuseReturning,
  writeEntries,
  type BaseEntryChange,
} from "./entries";
import { attachEntryFile, detachEntryFile } from "./entry-files";
import { bringBack, trashEntries } from "./entry-trash";
import { nameUndo } from "./operation";
import { MAX_WRITTEN_ENTRIES } from "./rules";
import type { Protected, Refused } from "./shared";

/**
 * Taking back what a line of the history did, part by part, see history-undo.ts. The database tells what that means
 * for each entry as it is now, see app.base_undo_plan. It is written the way everything else is, and what cannot be
 * is told with its reason.
 */

export type BaseUndoReason =
  /** The value, or an entry that would go to the trash, was changed since. That stays. */
  | "changed"
  /** The entry is in the trash since then. */
  | "deleted"
  /** The entry was deleted for good. */
  | "gone"
  | "field_deleted"
  /** The field has another type since then, which the value does not fit. */
  | "converted"
  /** About a link or file that the account may not see. */
  | "no_permission"
  /** What was linked or attached is in the trash or deleted for good. */
  | "target_missing"
  /** One of the ends takes one link and has another one, or there are as many files as there can be. */
  | "taken"
  /** The entries at the other end are in an archived base. */
  | "archived"
  /** They are in a base that is protected against changes. */
  | "protected"
  /** Such as an option or a member that is gone, or none in a field that is required by now. */
  | "invalid";

/** Of one part of an entry, or without a field of the whole entry. */
export type Kept = { id: string; field: string | null; reason: BaseUndoReason };

/** What the preview has seen of the line, or of one operation on it. */
export type UndoView = {
  lineId: string;
  operationId: string | null;
  upTo: string;
  unfinished: string[];
};

type List = {
  drop: string[];
  add: string[];
  /** Of an undo that runs: what the actor sees there, in its order. */
  now?: string[];
};
export type EntryPlan = {
  id: string;
  tableId: string;
  name: string | number | null;
  deleted: boolean;
  version: number;
  step: "trash" | "restore" | null;
  values: FieldValues;
  description: { text: string | null; revision: number } | null;
  links: Record<string, List>;
  /** Also under files, for those attached to the entry itself. */
  files: Record<string, List>;
  /** It changes by a link that the entry at the other end takes back. */
  mirrored: boolean;
  /** links: about links that do not come back. */
  kept: { field: string | null; reason: BaseUndoReason; links: boolean }[];
};

/** For entries of one table, without what cannot be set again. */
export async function planUndo(
  client: PoolClient,
  workspaceId: string,
  { lineId, operationId, upTo, unfinished }: UndoView,
  entryIds: string[],
  /** As app.base_undo_plan takes them. */
  {
    undoId = null,
    linking = false,
    texts = false,
  }: { undoId?: string | null; linking?: boolean; texts?: boolean } = {},
): Promise<EntryPlan[]> {
  const { rows } = await client.query<EntryPlan>(
    `SELECT entry_id AS id, table_id AS "tableId", entry_name AS name, is_trashed AS deleted, version, step,
            vals AS values, described AS description, links, files, mirrored, kept
       FROM app.base_undo_plan($1, $2, $3::bigint, $4::xid8[], $5, $6::uuid[], $7, $8)`,
    [lineId, operationId, upTo, unfinished, undoId, entryIds, linking, texts],
  );
  if (!rows[0]) return [];
  const refused = await refuseReturning(
    client,
    workspaceId,
    rows[0].tableId,
    rows.map(({ values }) => values),
  );
  rows.forEach(({ values, kept }, index) => {
    for (const field of refused[index]!) {
      delete values[field];
      kept.push({ field, reason: "invalid", links: false });
    }
  });
  return rows;
}

/** Why nothing can be taken back in the base, as app.base_undo_refusal tells it. */
export type UndoRefusal = "forbidden" | "archived" | Protected["status"];

/** The undo cannot go on, because the actor may not write there any more. */
export class UndoStopped extends Error {
  constructor(readonly reason: UndoRefusal) {
    super("The undo cannot go on");
    this.name = "UndoStopped";
  }
}
const stopped = (status: Refused["status"]) =>
  new UndoStopped(status === "not_found" ? "forbidden" : status);

/** So many texts of up to 100,000 characters are held at the same time. */
const DESCRIBED = 50;

type Part = {
  client: PoolClient;
  actor: Actor;
  baseId: string;
  tableId: string;
  linking: boolean;
  kept: Kept[];
};

const without = (now: string[], { drop }: List) =>
  now.filter((id) => !drop.includes(id));

/** What to write to the entry in this phase of the undo, null for nothing. */
function changeOf(
  { id, version, values, description, links, files }: EntryPlan,
  linking: boolean,
): (BaseEntryChange & { values: FieldValues }) | null {
  const lists: Record<string, string[]> = {};
  for (const [field, list] of Object.entries(links)) {
    const rest = without(list.now!, list);
    if (linking && list.add.length > 0) lists[field] = [...rest, ...list.add];
    if (!linking && list.drop.length > 0) lists[field] = rest;
  }
  if (!linking) {
    for (const [field, list] of Object.entries(files)) {
      if (field === "files") continue;
      lists[field] = [...without(list.now!, list), ...list.add];
    }
  }
  const all = linking ? lists : { ...values, ...lists };
  const text = linking ? null : description;
  if (Object.keys(all).length === 0 && !text) return null;
  return {
    id,
    version,
    values: all,
    description: text
      ? { text: text.text ?? "", revision: text.revision }
      : undefined,
  };
}

const REASONS: Partial<Record<string, BaseUndoReason>> = {
  [REFUSALS.link_unknown]: "target_missing",
  [REFUSALS.link_taken]: "taken",
  [REFUSALS.link_archived]: "archived",
  [REFUSALS.link_protected]: "protected",
  [REFUSALS.file_unknown]: "target_missing",
  [REFUSALS.file_limit]: "taken",
};

/** Writes the plans of locked entries. One wrong value refuses its entry, so the others of it are tried again. */
async function writePlans(part: Part, plans: EntryPlan[]): Promise<void> {
  const { client, baseId, tableId, linking, kept } = part;
  let open = plans.flatMap((plan) => changeOf(plan, linking) ?? []);
  while (open.length > 0) {
    const inputs = open;
    const written = await withoutMentions(client, () =>
      writeEntries(client, baseId, tableId, inputs, true),
    );
    if (written.status !== "written") throw stopped(written.status);
    open = [];
    written.results.forEach((result, index) => {
      if ("id" in result) return;
      const { id, description, ...rest } = inputs[index]!;
      if (result.status === "invalid_value") {
        const values = { ...rest.values };
        delete values[result.fieldId];
        kept.push({
          id,
          field: result.fieldId,
          reason: REASONS[result.message] ?? "invalid",
        });
        if (Object.keys(values).length > 0 || description) {
          open.push({ ...rest, id, description, values });
        }
      } else {
        kept.push({ id, field: null, reason: "changed" });
      }
    });
  }
}

async function writeAttachments(
  { actor, baseId, tableId, kept }: Part,
  plans: EntryPlan[],
): Promise<void> {
  for (const { id, files } of plans) {
    const ref = { baseId, tableId, entryId: id };
    for (const file of files.files?.drop ?? []) {
      const { status } = await detachEntryFile(actor, ref, file);
      if (status !== "detached" && status !== "not_found") {
        throw stopped(status);
      }
      if (status === "not_found") {
        kept.push({ id, field: "files", reason: "no_permission" });
      }
    }
    for (const file of files.files?.add ?? []) {
      const { status } = await attachEntryFile(actor, ref, file);
      if (status === "attached") continue;
      if (status !== "file_unknown" && status !== "file_limit") {
        throw stopped(status);
      }
      const reason = status === "file_limit" ? "taken" : "target_missing";
      kept.push({ id, field: "files", reason });
    }
  }
}

/** Brings entries back from the trash, and tells which of them are there again. */
async function restoreAll(
  { client, baseId, tableId, kept }: Part,
  plans: EntryPlan[],
): Promise<string[]> {
  if (plans.length === 0) return [];
  const done = await bringBack(client, baseId, tableId, plans);
  if (done.status !== "written") throw stopped(done.status);
  return done.results.flatMap((result, index) => {
    const { id } = plans[index]!;
    if (result.status !== "restored") {
      kept.push({ id, field: null, reason: "gone" });
      return [];
    }
    for (const { field } of result.takenLinks) {
      kept.push({ id, field: field.id, reason: "taken" });
    }
    if (result.hiddenTakenLinks > 0) {
      kept.push({ id, field: null, reason: "taken" });
    }
    if (result.lostLinks > 0) {
      kept.push({ id, field: null, reason: "target_missing" });
    }
    return [id];
  });
}

async function trashAll(
  { client, baseId, tableId, kept }: Part,
  plans: EntryPlan[],
): Promise<void> {
  if (plans.length === 0) return;
  const done = await trashEntries(client, baseId, tableId, plans);
  if (done.status !== "written") throw stopped(done.status);
  done.results.forEach((result, index) => {
    if (result.status === "deleted") return;
    kept.push({ id: plans[index]!.id, field: null, reason: "changed" });
  });
}

const inStep = (plans: EntryPlan[], step: EntryPlan["step"]) =>
  plans.filter((plan) => plan.step === step);

/**
 * Takes the next part back, at most MAX_WRITTEN_ENTRIES entries, in the transaction that is shared with the operations
 * of the actor. Whether there was one. Where it is stands in the database, so it goes on after a break and does nothing
 * twice.
 */
export async function undoNextPart(
  client: PoolClient,
  actor: Actor,
  undoId: string,
): Promise<boolean> {
  // Before the first lock: a token that was revoked makes the transaction read only.
  const { rows: found } = await client.query<{ refusal: string | null }>(
    "SELECT app.base_undo_refusal(base_id) AS refusal FROM base_undo WHERE id = $1",
    [undoId],
  );
  const refusal = found[0] ? found[0].refusal : "forbidden";
  if (refusal !== null) throw stopped(refusal as UndoRefusal);
  const { rows } = await client.query<
    Pick<Part, "baseId" | "linking"> &
      UndoView & {
        workspaceId: string;
        tableId: string | null;
        entryIds: string[] | null;
        place: number | null;
      }
  >(
    `SELECT base_id AS "baseId", workspace_id AS "workspaceId", line_id AS "lineId", operation_id AS "operationId",
            up_to::text AS "upTo", unfinished::text[] AS unfinished, linking, table_id AS "tableId",
            entries AS "entryIds", place
       FROM app.next_base_undo_part($1, $2)`,
    [undoId, MAX_WRITTEN_ENTRIES],
  );
  const next = rows[0];
  if (!next?.entryIds) return false;
  const { entryIds, place, tableId, baseId, workspaceId, linking, ...view } =
    next;
  const kept: Kept[] = [];
  const part: Part = {
    client,
    actor,
    baseId,
    tableId: tableId!,
    linking,
    kept,
  };
  const plan = (ids: string[], texts = false) =>
    planUndo(client, workspaceId, view, ids, { undoId, linking, texts });
  await nameUndo(client, undoId, view);
  await client.query("SELECT app.hold_base_undo($1, $2::uuid[])", [
    undoId,
    entryIds,
  ]);
  const plans = await plan(entryIds);
  const back = await restoreAll(part, inStep(plans, "restore"));
  // What else to do with them shows once their links are there again.
  const restored = back.length > 0 ? await plan(back) : [];
  const changing = [...inStep(plans, null), ...restored];
  if (!linking) await writeAttachments(part, changing);
  const isDescribed = ({ description }: EntryPlan) => description && !linking;
  await writePlans(
    part,
    changing.filter((one) => !isDescribed(one)),
  );
  const described = changing.filter(isDescribed).map(({ id }) => id);
  for (let at = 0; at < described.length; at += DESCRIBED) {
    await writePlans(
      part,
      await plan(described.slice(at, at + DESCRIBED), true),
    );
  }
  await trashAll(part, inStep(plans, "trash"));
  for (const { id, kept: found } of [
    ...plans.filter(({ step }) => step !== "restore"),
    ...restored,
  ]) {
    for (const { field, reason, links } of found) {
      if (links === linking) kept.push({ id, field, reason });
    }
  }
  await client.query("SELECT app.keep_base_undo_part($1, $2, $3::jsonb)", [
    undoId,
    place,
    JSON.stringify(kept),
  ]);
  return true;
}
