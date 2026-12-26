import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  attachEntryFile,
  detachEntryFile,
  writeBaseEntries,
  type WrittenBaseEntry,
} from "@/lib/bases";
import { UUID } from "@/lib/bases/entry";
import type { Protected } from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { withoutMentions } from "@/lib/notifications/text-mentions";
import { holdBases, lockPlaces } from "@/lib/places/target";
import {
  EXECUTION_SHOWN_SQL,
  listItems,
  type ImportJob,
  type ItemPage,
  type ItemQuery,
} from "../job";
import {
  ofOneTable,
  startBaseComparison,
  type BaseComparison,
  type ComparedBaseItem,
} from "./comparison";
import type { SourceEntry } from "./format";
import {
  lockBaseImport,
  selectBaseImportState,
  type BaseImportState,
} from "./index";
import {
  BaseImportFailure,
  enqueueBaseImport,
  throwWhenClosed,
  type ImportBase,
} from "./job";
import type { TablePlan } from "./mapping";
import {
  changedEntry,
  idsOf,
  linkLists,
  missingFiles,
  newEntry,
  problem,
  type BaseProblem,
  type ExecutionObject,
  type LinkLists,
} from "./plan";
import { reconcileBaseImport } from "./reconciliation";
import type { BaseExecutionResult, BasePreviewOutcome } from "./rules";
import {
  addStructure,
  finishStructure,
  mayManage,
  placed,
  recordOrigins,
  whileExecuting,
} from "./structure";
import { takeFiles } from "./take-files";
import { takeViews } from "./take-views";

/**
 * The execution of a preview: first the tables, fields and options that are new, then the files of an archive,
 * then the values of all entries, then the files attached to them, then the links between them, then what of
 * the structure had to wait for that, then the saved views, and last the comparison with the source. The work is done in parts with a
 * transaction each, and every entry remembers its next step, so a part that is interrupted or delivered twice
 * neither repeats nor leaves out anything.
 *
 * An entry that is in the base already stays as it is, unless a manager of the base chose it to be
 * overwritten and nobody has changed it since the preview.
 */

/** Entries per transaction. Attached files are written one by one, and everybody else waits for the last one. */
const PART = { entry: 500, files: 50, links: 500 };

/** All that differ, or those to overwrite by the ids of their table and their own in the source. */
export type BaseOverwrite = "different" | { table: string; id: string }[];
export type RequestBaseExecutionResult =
  | { status: "requested"; import: BaseImportState }
  | {
      status:
        | "not_found"
        | "not_previewed"
        | "archived"
        | Protected["status"]
        /** Overwriting needs project.manage, and so does adding to the structure. */
        | "forbidden"
        | "needs_manage"
        /** The execution goes on with what was chosen when it started. */
        | "already_chosen";
    }
  | {
      status: "invalid_choice";
      /** Index in the list. */
      index: number;
      reason: "unknown" | "not_different";
    }
  | VersionConflict;

/**
 * Lets the worker execute the preview, and overwrite the entries that are chosen. One that got stuck or
 * failed goes on where it stopped, with the first choice.
 */
export async function requestBaseExecution(
  actor: Actor,
  importId: string,
  version: number,
  overwrite?: BaseOverwrite,
): Promise<RequestBaseExecutionResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount<RequestBaseExecutionResult>(
    actor,
    async (client) => {
      const refused = await lockBaseImport(client, importId, version);
      if (refused) return refused;
      const { rows } = await client.query<
        ImportBase & {
          isPreviewed: boolean;
          isStarted: boolean;
          isArchived: boolean;
          refusal: Protected["status"] | null;
          needsManage: boolean;
          objects: ExecutionObject[] | null;
        }
      >(
        `SELECT i.workspace_id AS "workspaceId", i.base_id AS "baseId", i.source, i.format,
              i.status = 'previewed' AS "isPreviewed",
              i.status <> 'executed' AND ${EXECUTION_SHOWN_SQL} AS "isStarted",
              (SELECT b.archived_at IS NOT NULL FROM base b WHERE b.id = i.base_id) AS "isArchived",
              app.base_refusal(i.base_id) AS refusal,
              COALESCE((i.summary->>'needsManage')::boolean, false) AS "needsManage", i.objects
         FROM base_import i WHERE i.id = $1`,
        [importId],
      );
      const {
        isPreviewed,
        isStarted,
        isArchived,
        refusal,
        needsManage,
        objects,
        ...base
      } = rows[0]!;
      const isManager = await mayManage(client, base);
      if (overwrite && !isManager) return { status: "forbidden" };
      if (overwrite && isStarted) return { status: "already_chosen" };
      if (!isPreviewed && !isStarted) return { status: "not_previewed" };
      if (isArchived) return { status: "archived" };
      if (refusal) return { status: refusal };
      if (!isStarted) {
        if (needsManage && !isManager) return { status: "needs_manage" };
        const wrong =
          overwrite && (await chooseEntries(client, importId, overwrite));
        if (wrong) return wrong;
        await recordOrigins(client, base, placed(objects!));
        await keepDecisions(client, importId);
      }
      // The new time limit also raises the version, which ends the jobs of an earlier request. It
      // deletes an execution whose actor lost its rights for good.
      await client.query(
        `UPDATE base_import
          SET status = 'executing', error_code = NULL, error = NULL, expires_at = now() + interval '7 days'
        WHERE id = $1`,
        [importId],
      );
      const state = await selectBaseImportState(client, importId);
      await enqueueBaseImport(client, actor, state);
      return { status: "requested", import: state };
    },
  );
}

/** For the next import from the source. What was to be new is found by its origin then. */
const keepDecisions = (client: PoolClient, importId: string) =>
  client.query(
    `INSERT INTO base_import_source AS s (workspace_id, base_id, source, mapping)
     SELECT i.workspace_id, i.base_id, i.source, COALESCE((
              SELECT jsonb_agg(d.one ORDER BY d.n)
                FROM jsonb_array_elements(i.mapping) WITH ORDINALITY d(one, n)
               WHERE d.one->>'action' <> 'new'), '[]')
       FROM base_import i WHERE i.id = $1
     ON CONFLICT (base_id, source) DO UPDATE SET mapping = excluded.mapping
      WHERE s.mapping <> excluded.mapping`,
    [importId],
  );

/** Keeps which entries to overwrite. Null when all of them can be. */
async function chooseEntries(
  client: PoolClient,
  importId: string,
  overwrite: BaseOverwrite,
): Promise<Extract<
  RequestBaseExecutionResult,
  { status: "invalid_choice" }
> | null> {
  if (overwrite === "different") {
    await client.query(
      `UPDATE base_import_item SET overwrite = true WHERE import_id = $1 AND outcome = 'different'`,
      [importId],
    );
    // Those of an archive, also where no entry names them.
    await client.query(
      "UPDATE base_import_content SET overwrite = true WHERE import_id = $1 AND origin_id IS NOT NULL",
      [importId],
    );
    return null;
  }
  const { rows } = await client.query<{
    number: number | null;
    outcome: BasePreviewOutcome | null;
  }>(
    `SELECT x.number, x.outcome
       FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY c(one, n)
       LEFT JOIN base_import_item x
         ON x.import_id = $1 AND x.origin_table = c.one->>'table' AND x.origin_id = c.one->>'id'
      ORDER BY c.n`,
    [importId, JSON.stringify(overwrite)],
  );
  const index = rows.findIndex(({ outcome }) => outcome !== "different");
  if (index >= 0) {
    return {
      status: "invalid_choice",
      index,
      reason: rows[index]!.number === null ? "unknown" : "not_different",
    };
  }
  await client.query(
    "UPDATE base_import_item SET overwrite = true WHERE import_id = $1 AND number = ANY ($2::integer[])",
    [importId, rows.map(({ number }) => number)],
  );
  return null;
}

/** The step of the worker for an import that is executing. */
export async function executeBaseImport(job: ImportJob): Promise<void> {
  if (await addStructure(job)) return;
  const comparison = await startBaseComparison(job);
  if (!comparison) return;
  if (!(await takeFiles(job, comparison))) return;
  if (!(await writeStep(job, comparison, "entry"))) return;
  if (!(await writeStep(job, comparison, "files"))) return;
  if (!(await writeStep(job, comparison, "links"))) return;
  if (await finishStructure(job)) return;
  if (!(await takeViews(job, comparison))) return;
  await reconcileBaseImport(job);
}

type OpenItem = {
  number: number;
  table: string;
  data: SourceEntry;
  outcome: BasePreviewOutcome;
  overwrite: boolean;
  /** The entry has this version unless somebody else changed it. Null for a new one. */
  entryVersion: number | null;
};
type Item = OpenItem & { compared: ComparedBaseItem };
/** What a part did for one entry. */
type Done = {
  number: number;
  step: "files" | "links" | "done";
  executed?: BaseExecutionResult;
  version?: number;
  problems?: BaseProblem[];
};
type Part = {
  client: PoolClient;
  job: ImportJob;
  base: ImportBase;
  table: TablePlan;
  comparison: BaseComparison;
};

const WRITE = {
  entry: writeEntries,
  files: writeAttachments,
  links: writeLinks,
};

/** Does a step of all entries that still need it. False when the import no longer waits for this job. */
async function writeStep(
  job: ImportJob,
  comparison: BaseComparison,
  step: keyof typeof WRITE,
): Promise<boolean> {
  for (let after = 0; ;) {
    const last = await whileExecuting(job, async (client, base) => {
      const { rows } = await client.query<OpenItem>(
        `SELECT number, origin_table AS "table", data, outcome, overwrite, entry_version AS "entryVersion"
           FROM base_import_item
          WHERE import_id = $1 AND step = $2 AND number > $3 ORDER BY number LIMIT $4`,
        [job.importId, step, after, PART[step]],
      );
      const open = ofOneTable(rows);
      if (open.length === 0) return 0;
      const compared = await comparison.compare(client, base, open);
      const table = comparison.plan.tables.get(open[0]!.table)!;
      const items = open.map((item, i) => ({
        ...item,
        compared: compared[i]!,
      }));
      const part = { client, job, base, table, comparison };
      await saveSteps(client, job.importId, await WRITE[step](part, items));
      return open.at(-1)!.number;
    });
    if (last === null) return false;
    // Once more from the start: links that somebody changed meanwhile are still open.
    if (last === 0 && after === 0) return true;
    after = last;
  }
}

async function saveSteps(
  client: PoolClient,
  importId: string,
  done: Done[],
): Promise<void> {
  const saved = await client.query(
    `UPDATE base_import_item i
        SET step = r.step, executed = COALESCE(r.executed, i.executed),
            entry_version = COALESCE(r.version, i.entry_version),
            problems = i.problems || COALESCE(r.problems, '[]')
       FROM jsonb_to_recordset($2::jsonb)
         AS r (number integer, step text, executed text, version integer, problems jsonb)
      WHERE i.import_id = $1 AND i.number = r.number`,
    [importId, JSON.stringify(done)],
  );
  // The policies leave out rows without an error. Whoever just lost the permission must not write
  // an entry whose next step is not kept.
  if (saved.rowCount !== done.length) {
    throw new Error("Not every step of the import could be kept");
  }
}

type Touched = { id: string; version: number }[];

/**
 * Lets the entries that are still to be overwritten follow what one call has done to them by linking
 * others. It adds one version at most, so whatever others changed is still told apart.
 */
async function followVersions(
  client: PoolClient,
  { baseId, source }: ImportBase,
  importId: string,
  touched: Touched,
): Promise<void> {
  await client.query(
    `UPDATE base_import_item i SET entry_version = r.version
       FROM jsonb_to_recordset($4::jsonb) AS r (id uuid, version integer)
       JOIN base_import_origin o ON o.entry_id = r.id AND o.base_id = $2 AND o.source = $3
      WHERE i.import_id = $1 AND i.origin_table = o.origin_table AND i.origin_id = o.origin_id
        AND i.overwrite AND i.step <> 'done' AND i.entry_version = r.version - 1`,
    [importId, baseId, source, JSON.stringify(touched)],
  );
}

async function write(
  { client, job, base, table }: Part,
  inputs: Parameters<typeof writeBaseEntries>[3],
): Promise<{ results: WrittenBaseEntry[]; touched: Touched }> {
  // Whom the source mentions is no reason to tell anybody.
  const written = await withoutMentions(client, () =>
    writeBaseEntries(job.actor, base.baseId, table.target!.id, inputs),
  );
  throwWhenClosed(written);
  // The import was visible in this transaction, so the base was as well.
  if (written.status !== "written") throw new Error("Nothing can be written");
  // Without a link nothing new touches another entry.
  if (inputs[0]?.id !== undefined && written.touched.length > 0) {
    await followVersions(client, base, job.importId, written.touched);
  }
  return written;
}

/** Why the base did not take an entry. */
function refusal(
  { fields }: TablePlan,
  result: Exclude<WrittenBaseEntry, { id: string }>,
): BaseProblem {
  switch (result.status) {
    case "invalid_value":
      return problem("invalid_value", sourceField(fields, result.fieldId), {
        message: result.message,
      });
    case "version_conflict":
    case "description_conflict":
      return problem("conflict");
    default:
      return problem("invalid_value", null, {
        message: "The base does not take the entry.",
      });
  }
}
const sourceField = (fields: TablePlan["fields"], fieldId: string) =>
  [...fields.values()].find(({ target }) => target?.id === fieldId)?.source
    .id ?? null;

/** Somebody deleted it, before the preview or since. */
const isInTrash = ({ exceptions }: ComparedBaseItem) =>
  exceptions.some(({ reason }) => reason === "in_trash");

/** Links come after the attached files, and end by themselves when there are none. */
const nextStep = ({
  hasAttachments,
  hasLinks,
}: Pick<ReturnType<typeof newEntry>, "hasAttachments" | "hasLinks">) =>
  hasAttachments ? "files" : hasLinks ? "links" : "done";

/** Values of new entries and of those to overwrite. */
async function writeEntries(part: Part, items: Item[]): Promise<Done[]> {
  const { client, base, table } = part;
  const done: Done[] = [];
  const end = (
    { number }: Item,
    executed: BaseExecutionResult,
    problems: BaseProblem[] = [],
  ) => done.push({ number, step: "done", executed, problems });
  const fresh: Item[] = [];
  const chosen: Item[] = [];
  for (const item of items) {
    const { outcome, overwrite, compared } = item;
    if (table.entry.action === "skip") end(item, "skipped");
    else if (isInTrash(compared)) end(item, "skipped", [problem("in_trash")]);
    else if (compared.entryId) {
      if (overwrite) chosen.push(item);
      else end(item, "unchanged");
    } else if (outcome !== "new" || compared.outcome !== "new") {
      const required = compared.exceptions.flatMap(
        ({ field, reason, value }) =>
          reason === "required"
            ? problem("required", field, { message: String(value) })
            : [],
      );
      end(
        item,
        "rejected",
        required.length > 0 ? required : [problem("stale_preview")],
      );
    } else if (!table.target) end(item, "rejected", [problem("not_created")]);
    else fresh.push(item);
  }
  // Changes lock entries, what is new needs no lock.
  if (chosen.length > 0) await overwriteEntries(part, chosen, done);
  if (fresh.length === 0) return done;

  const made = fresh.map(({ compared }) => newEntry(table, compared));
  const { results } = await write(
    part,
    made.map(({ values, description }) => ({ values, description })),
  );
  const origins: Parameters<typeof recordOrigins>[2][number][] = [];
  results.forEach((result, i) => {
    const item = fresh[i]!;
    if (!("id" in result)) {
      end(item, "rejected", [refusal(table, result)]);
      return;
    }
    const { problems } = made[i]!;
    origins.push({
      kind: "entry",
      table: item.table,
      field: null,
      source: item.data.id,
      target: result.id,
    });
    done.push({
      number: item.number,
      step: nextStep(made[i]!),
      executed: "created",
      problems,
    });
  });
  await recordOrigins(client, base, origins);
  return done;
}

async function overwriteEntries(
  part: Part,
  items: Item[],
  done: Done[],
): Promise<void> {
  const { client, base, table } = part;
  const keep = ({ number }: Item, why: BaseProblem) =>
    done.push({ number, step: "done", executed: "unchanged", problems: [why] });
  if (!(await mayManage(client, base))) {
    for (const item of items) keep(item, problem("forbidden"));
    return;
  }
  const changes = items.map((item) => ({
    item,
    id: item.compared.entryId!,
    ...changedEntry(table, item.compared),
  }));
  // All locks before the versions are compared, because from then on nobody else may change them.
  const linkFields = new Set(
    table.target!.fields.flatMap(({ id, type }) => (type === "link" ? id : [])),
  );
  await client.query("SELECT app.hold_base_entries($1, $2::jsonb)", [
    table.target!.id,
    JSON.stringify(
      changes.map(({ id, values }) => ({
        id,
        links: Object.fromEntries(
          Object.entries(values).filter(([field]) => linkFields.has(field)),
        ),
      })),
    ),
  ]);
  const { rows } = await client.query<{
    id: string;
    version: number;
    revision: number;
  }>(
    `SELECT e.id, e.version, COALESCE(d.revision, 0) AS revision
       FROM base_entry e LEFT JOIN base_entry_description d ON d.entry_id = e.id
      WHERE e.id = ANY ($1::uuid[])`,
    [changes.map(({ id }) => id)],
  );
  const current = new Map(rows.map((entry) => [entry.id, entry]));
  const open = changes.filter(({ item, id }) => {
    const isSame =
      current.get(id)?.version === item.entryVersion &&
      item.compared.version === item.entryVersion;
    if (!isSame) keep(item, problem("conflict"));
    return isSame;
  });
  if (open.length === 0) return;
  const { results } = await write(
    part,
    open.map(({ item, id, values, description }) => ({
      id,
      version: item.entryVersion!,
      values,
      // The entry has the version that was compared, and with it that description.
      description:
        description === undefined
          ? undefined
          : { text: description, revision: current.get(id)!.revision },
    })),
  );
  results.forEach((result, i) => {
    const { item, problems } = open[i]!;
    if (!("id" in result)) keep(item, refusal(table, result));
    else {
      done.push({
        number: item.number,
        step: nextStep(open[i]!),
        executed: "overwritten",
        version: result.version,
        problems,
      });
    }
  });
}

/**
 * The files attached to the entries themselves. A new entry only gets some, one that is overwritten also loses
 * those that the source does not have, unless somebody changed them since the preview.
 */
async function writeAttachments(part: Part, items: Item[]): Promise<Done[]> {
  const { client, job, base, table } = part;
  const isManager =
    items.some(({ overwrite }) => overwrite) && (await mayManage(client, base));
  const seen = await selectSeenAttachments(client, job.importId, items);
  const open = items.map((item) => {
    const { number, overwrite, compared } = item;
    const { entryId, attachments = [], current } = compared;
    const before = current?.attachments ?? [];
    const plan = {
      ...{ number, entryId, problems: [] as BaseProblem[] },
      ...{ add: [] as string[], remove: [] as string[] },
    };
    if (!entryId) {
      const code = isInTrash(compared) ? "in_trash" : "stale_preview";
      plan.problems.push(problem(code));
    } else if (overwrite && !isManager)
      plan.problems.push(problem("forbidden"));
    else if (overwrite && !isSameSet(seen.get(number), before)) {
      plan.problems.push(problem("conflict"));
    } else {
      const wanted = idsOf(attachments);
      if (wanted.length < attachments.length) {
        plan.problems.push(missingFiles(null, attachments));
      }
      plan.add = wanted.filter((id) => !before.includes(id));
      if (overwrite) plan.remove = before.filter((id) => !wanted.includes(id));
    }
    return plan;
  });
  const changing = open.filter(
    ({ add, remove }) => add.length + remove.length > 0,
  );
  if (changing.length > 0) {
    // All locks before the first change is told, in the order of everybody who writes entries and files.
    await lockPlaces(client, [base.baseId]);
    if (!(await holdBases(client, [base.baseId]))) {
      throw new BaseImportFailure("base_archived");
    }
    await client.query("SELECT app.hold_base_entries($1, $2::jsonb)", [
      table.target!.id,
      JSON.stringify(changing.map(({ entryId }) => ({ id: entryId }))),
    ]);
    await client.query("SELECT app.hold_files($1::uuid[])", [
      changing.flatMap(({ add, remove }) => [...add, ...remove]),
    ]);
  }
  for (const { entryId, add, remove, problems } of changing) {
    const ref = {
      baseId: base.baseId,
      tableId: table.target!.id,
      entryId: entryId!,
    };
    for (const id of remove) await detachEntryFile(job.actor, ref, id);
    for (const id of add) {
      const { status } = await attachEntryFile(job.actor, ref, id);
      if (status === "file_unknown") problems.push(problem("missing_file"));
      else if (status === "file_limit") {
        problems.push(problem("too_many_files"));
      } else if (status !== "attached") {
        throw new Error("A file could not be attached");
      }
    }
  }
  return open.map(({ number, problems }) => ({
    number,
    step: "links",
    problems,
  }));
}

const isSameSet = (a: readonly string[] | undefined, b: readonly string[]) =>
  a?.length === b.length && a.every((id) => b.includes(id));

/** What the preview saw attached to the entries that are overwritten: their version does not tell of it. */
async function selectSeenAttachments(
  client: PoolClient,
  importId: string,
  items: readonly Item[],
): Promise<Map<number, string[]>> {
  const { rows } = await client.query<{ number: number; ids: string[] }>(
    `SELECT i.number, c.one -> 'oldValue' AS ids
       FROM base_import_item i CROSS JOIN LATERAL jsonb_array_elements(i.result -> 'changes') c (one)
      WHERE i.import_id = $1 AND i.number = ANY ($2::integer[])
        AND c.one ->> 'field' IS NULL AND jsonb_typeof(c.one -> 'oldValue') = 'array'`,
    [
      importId,
      items.flatMap(({ number, overwrite }) => (overwrite ? number : [])),
    ],
  );
  return new Map(rows.map(({ number, ids }) => [number, ids]));
}

/** One entry whose links are to be written. */
type Linking = {
  item: Item;
  id: string;
  version: number;
  lists: LinkLists;
  problems: BaseProblem[];
};

async function writeLinks(part: Part, items: Item[]): Promise<Done[]> {
  const { client, base, table } = part;
  const done: Done[] = [];
  const end = ({
    item: { number },
    problems,
  }: Pick<Linking, "item" | "problems">) =>
    done.push({ number, step: "done", problems });
  const isManager =
    items.some(({ overwrite }) => overwrite) && (await mayManage(client, base));
  let open: Linking[] = [];
  for (const item of items) {
    const { compared, overwrite, entryVersion } = item;
    const { entryId, version } = compared;
    if (!entryId) {
      const code = isInTrash(compared) ? "in_trash" : "stale_preview";
      end({ item, problems: [problem(code)] });
    } else if (overwrite && !isManager) {
      end({ item, problems: [problem("forbidden")] });
    } else {
      open.push({
        item,
        id: entryId,
        // To a new entry the import only adds, whatever others did to it.
        version: overwrite ? entryVersion! : version!,
        ...linkLists(table, compared, overwrite),
      });
    }
  }
  await leaveTaken(part, open);
  // Each round leaves out a list of every entry that is still open.
  for (;;) {
    for (const one of open) if (one.lists.size === 0) end(one);
    open = open.filter(({ lists }) => lists.size > 0);
    if (open.length === 0) break;
    const written = await write(
      part,
      open.map(({ id, version, lists }) => ({
        id,
        version,
        values: Object.fromEntries(lists),
      })),
    );
    const versions = new Map(written.touched.map((x) => [x.id, x.version]));
    open = open.filter((one, i) => {
      const result = written.results[i]!;
      if ("id" in result) {
        end(one);
        return false;
      }
      const isConflict = result.status === "version_conflict";
      // Somebody changed the links of a new entry meanwhile: it stays open and is read again.
      if (isConflict && !one.item.overwrite) return false;
      one.problems.push(refusal(table, result));
      if (result.status !== "invalid_value") {
        end(one);
        return false;
      }
      one.lists.delete(result.fieldId);
      // Another entry of this part may have linked it.
      const version = versions.get(one.id);
      if (version === one.version + 1) one.version = version;
      return true;
    });
  }
  return done;
}

/** Takes out of the lists what takes one link at its end and has another one. */
async function leaveTaken(
  { client, table, comparison: { plan } }: Part,
  open: Linking[],
): Promise<void> {
  for (const { source, type, target } of table.fields.values()) {
    const other = target?.link?.otherSideId;
    if (type !== "link" || !other) continue;
    const to = plan.tables.get(source.link!.table!)!.target!;
    const isOne =
      to.fields.find(({ id }) => id === other)?.link?.multiple === false;
    const named = open.filter(({ lists }) => lists.has(target.id));
    if (!isOne || named.length === 0) continue;
    const { rows } = await client.query<{ id: string; targets: string[] }>(
      "SELECT entry_id AS id, targets FROM app.base_entry_links($1, $2::uuid[], $3::uuid[], 0)",
      [
        to.id,
        [...new Set(named.flatMap(({ lists }) => lists.get(target.id)!))],
        [other],
      ],
    );
    const takenBy = new Map(rows.map(({ id, targets }) => [id, targets[0]]));
    for (const one of named) {
      const list = one.lists.get(target.id)!;
      const free = list.filter((id) => (takenBy.get(id) ?? one.id) === one.id);
      if (free.length === list.length) continue;
      const taken = new Set(list.filter((id) => !free.includes(id)));
      const references = (
        one.item.compared.linked.get(source.id) ?? []
      ).flatMap(({ entryId, originId }) =>
        entryId !== null && taken.has(entryId) ? originId : [],
      );
      one.problems.push(problem("link_taken", source.id, { references }));
      one.lists.set(target.id, free);
    }
  }
}

export type BaseExecutionItem = {
  /** From 1, in the order of the source. */
  number: number;
  /** Ids in the source. */
  table: string;
  id: string;
  title: string;
  /** Null while it is still to come. */
  result: BaseExecutionResult | null;
  entryId: string | null;
  problems: BaseProblem[];
};
export type BaseExecutionField = keyof BaseExecutionItem;

const ITEM_SQL: Record<BaseExecutionField, string> = {
  number: "t.number",
  table: "t.origin_table",
  id: "t.origin_id",
  title: "t.title",
  result: "t.executed",
  entryId: `(SELECT o.entry_id FROM base_import_origin o
              WHERE o.base_id = i.base_id AND o.source = i.source AND o.kind = 'entry'
                AND o.origin_table = t.origin_table AND o.origin_field = '' AND o.origin_id = t.origin_id)`,
  problems: "t.problems",
};

/** What became of the entries, in the order of the source, also while the import is being executed. */
export const listBaseExecution = (
  actor: Actor,
  importId: string,
  input: ItemQuery & {
    /** Id of a table in the source. */
    table?: string;
    result?: BaseExecutionResult;
    /** Only entries that were not written, in whole or in part. */
    withProblems?: boolean;
    fields: readonly BaseExecutionField[];
  },
): Promise<ItemPage<Partial<BaseExecutionItem>>> =>
  listItems(actor, importId, input, {
    table: "base_import",
    fields: Object.fromEntries(input.fields.map((f) => [f, ITEM_SQL[f]])),
    shown: EXECUTION_SHOWN_SQL,
    filters: [
      { by: "t.origin_table", value: input.table },
      { by: "t.executed", value: input.result },
      {
        by: "(t.problems <> '[]')::text",
        value: input.withProblems ? "true" : undefined,
      },
    ],
  });
