import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import type { ArchivedReview } from "@/lib/export/page-format";
import type { FieldValues } from "@/lib/fields";
import {
  detectContentType,
  registerKeys,
  releaseUpload,
  SNIFFED_BYTES,
  type UploadTarget,
} from "@/lib/files";
import {
  addPageReview,
  createPage,
  readPageState,
  type PageState,
} from "@/lib/pages";
import { legacyLabelsSql, typeSql } from "@/lib/pages/page-types";
import { ConversionError } from "@/lib/pages/collab";
import { isPageOf, UUID } from "@/lib/pages/read";
import { StorageNotFoundError } from "@/lib/storage";
import { addSymbol } from "@/lib/symbols";
import { muteWebhooks } from "@/lib/webhooks";
import { withContent, type StoredContent } from "../archive";
import { EXECUTION_SHOWN_SQL } from "../job";
import { nextPart, PART } from "../plan";
import type { PreviewOutcome } from "../rules";
import type { LinkTarget } from "./analyze";
import { differingFields } from "./fields";
import {
  isUnfilled,
  type Difference,
  type UnresolvedLink,
  type WrittenPage,
} from "./compare";
import { selectCurrent } from "./comparison";
import {
  selectPageImportState,
  lockPageImport,
  type PageImportState,
} from "./index";
import {
  listPageItems,
  SOURCE_SQL,
  type PageItemPage,
  type PageItemQuery,
} from "./items";
import {
  enqueuePageImport,
  PageImportFailure,
  whileCurrent,
  type ImportPlace,
  type PageImportJob,
} from "./job";
import {
  choosePages,
  mayOverwrite,
  overwritePage,
  type InvalidPageChoice,
  type PageOverwrite,
} from "./overwrite";
import type { PagePreviewItem } from "./preview";
import {
  finishPageExecution,
  type ReconciledPageOutcome,
} from "./reconciliation";
import type {
  PageExecutionResult,
  PageImportKind,
  PageProblem,
  PageProblemCode,
} from "./rules";
import { readSymbolImage, type ArchivedSymbol } from "./symbol";
import { prepareContents } from "./write";

/**
 * The execution of a preview. Each job of the worker does one part of it in one transaction and adds
 * the job for the next one: first all pages, still empty, and all files, then the contents of the
 * pages, because they refer to pages and files, then the Markdown files as they are, and last the
 * comparison with the source. Every entry remembers its next step, so a part that is interrupted or
 * delivered twice neither repeats nor leaves out anything.
 *
 * What is in Qatlas One already stays as it is, unless it was chosen to be overwritten or waits for the
 * content that an interrupted import did not write any more.
 */

export type RequestPageExecutionResult =
  | { status: "requested"; import: PageImportState }
  | {
      status:
        | "not_found"
        | "not_previewed"
        | "executed"
        /** Overwriting needs project.manage. */
        | "forbidden"
        /** The execution goes on with what was chosen when it started. */
        | "already_chosen"
        /** The place takes no pages. */
        | "archived";
    }
  | InvalidPageChoice
  | VersionConflict;

/**
 * Lets the worker execute the preview, and overwrite what is chosen. One that got stuck or failed
 * goes on where it stopped, with the first choice.
 */
export async function requestPageExecution(
  actor: Actor,
  importId: string,
  version: number,
  overwrite?: PageOverwrite,
): Promise<RequestPageExecutionResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const refused = await lockPageImport(client, importId, version);
    if (refused) return refused;
    const { rows } = await client.query<
      Pick<ImportPlace, "placeId" | "kind"> & {
        status: string;
        isStarted: boolean;
        isOpen: boolean;
      }
    >(
      `SELECT i.status, ${EXECUTION_SHOWN_SQL} AS "isStarted", p.id AS "placeId", p.kind,
              app.place_is_open(p.id) AS "isOpen"
         FROM page_import i JOIN place p ON p.id = i.place_id WHERE i.id = $1`,
      [importId],
    );
    const { status, isStarted, isOpen, ...place } = rows[0]!;
    if (status === "executed") return { status: "executed" as const };
    if (!isStarted && status !== "previewed") {
      return { status: "not_previewed" as const };
    }
    if (overwrite) {
      if (!(await mayOverwrite(client, place))) {
        return { status: "forbidden" as const };
      }
      if (isStarted) return { status: "already_chosen" as const };
    }
    if (!isOpen) return { status: "archived" as const };
    if (overwrite) {
      const invalid = await choosePages(client, importId, overwrite);
      if (invalid) return invalid;
    }
    if (!isStarted) await rememberDecisions(client, importId);
    // The new time limit also raises the version, which ends the jobs of an earlier request. It
    // deletes an execution whose actor lost its rights for good.
    await client.query(
      `UPDATE page_import
          SET status = 'executing', error_code = NULL, expires_at = now() + interval '7 days'
        WHERE id = $1`,
      [importId],
    );
    const state = await selectPageImportState(client, importId);
    await enqueuePageImport(client, actor, state);
    return { status: "requested" as const, import: state };
  });
}

/** For the next import from this source: an interrupted one has to find its pages again too. */
const rememberDecisions = (client: PoolClient, importId: string) =>
  client.query(
    `INSERT INTO page_import_source
       (workspace_id, place_id, source, strips_root, parent_id, type_mapping, default_type_id,
        keep_originals)
     SELECT workspace_id, place_id, source, strips_root, parent_id, type_mapping, default_type_id,
            keep_originals
       FROM page_import WHERE id = $1
     ON CONFLICT (place_id, source) DO UPDATE
       SET strips_root = excluded.strips_root, parent_id = excluded.parent_id,
           type_mapping = excluded.type_mapping, default_type_id = excluded.default_type_id,
           keep_originals = excluded.keep_originals`,
    [importId],
  );

type Step = "object" | "content" | "done";
export type Item = {
  number: number;
  kind: PageImportKind;
  path: string;
  /** Of the page above, null at the top of the import. */
  parentPath: string | null;
  title: string;
  sha256: string | null;
  hasError: boolean;
  targets: LinkTarget[];
  /** Null for a folder without one, and once it became a version of a file. */
  content: StoredContent | null;
  symbol: ArchivedSymbol | null;
  symbolImage: StoredContent | null;
  review: ArchivedReview | null;

  outcome: PreviewOutcome;
  /** Null when the source says nothing about them, and in a preview from before pages had labels. */
  labels: string[] | null;
  /** Deprecated, what counts in such a preview. */
  type: string | null;
  /** Null when the source says nothing about them. */
  customFields: FieldValues | null;
  changes: Difference[];
  isUnfilled: boolean;
  blockedBy: PagePreviewItem["blockedBy"];
  /** The page or file that the preview saw, and the page above it. */
  objectId: string | null;
  seenParentId: string | null;
  /** The page has these unless somebody else changed it. */
  version: number | null;
  revision: number | null;

  /** Chosen to be overwritten. */
  overwrite: boolean;
  executed: PageExecutionResult | null;
  /** The page of this path, as it was before the transaction. */
  pageId: string | null;
};

/** What a transaction of the execution has. */
export type Run = {
  client: PoolClient;
  actor: Actor;
  place: ImportPlace;
  /** The page under which the import goes, null for the top. */
  parentId: string | null;
  mayOverwrite: boolean;
};
/** What a part did for one entry. */
export type Done = {
  number: number;
  step: Step;
  executed?: PageExecutionResult;
  version?: number;
  revision?: number;
  problems?: PageProblem[];
};
export type Apply = (run: Run) => Promise<Done[]>;

export const problem = (
  code: PageProblemCode,
  field: PageProblem["field"] = null,
): PageProblem => ({ code, field });

/** The job of the worker for an import that is being executed. */
export async function executePages(job: PageImportJob): Promise<void> {
  const { actor, importId } = job;
  const part = await whileCurrent(job, (client) =>
    selectPart(client, importId),
  );
  if (!part) return;
  const { step, items } = part;
  if (step === "done") return finishPageExecution(job);
  // Everything that takes time comes before the transaction, which holds locks.
  const apply = await (step === "object" ? prepareObjects : prepareContents)(
    job,
    items,
  );
  if (!apply) return;
  await whileCurrent(job, async (client, place) => {
    await muteWebhooks(client);
    // Two imports from the same source would otherwise create the same page at the same time.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`page_import:${place.placeId}:${place.source}`],
    );
    const { rows } = await client.query<{
      parentId: string | null;
      isOpen: boolean;
      open: number;
    }>(
      `SELECT i.parent_id AS "parentId", app.place_is_open(i.place_id) AS "isOpen",
              (SELECT count(*)::integer FROM page_import_item t
                WHERE t.import_id = i.id AND t.step = $2 AND t.number = ANY ($3::integer[])) AS open
         FROM page_import i WHERE i.id = $1`,
      [importId, step, items.map(({ number }) => number)],
    );
    const { parentId, isOpen, open } = rows[0]!;
    // The same job was delivered twice, and the other one goes on.
    if (open !== items.length) return;
    if (!isOpen) throw new PageImportFailure("place_archived");
    const done = await apply({
      client,
      actor,
      place,
      parentId,
      mayOverwrite:
        items.some(({ overwrite }) => overwrite) &&
        (await mayOverwrite(client, place)),
    });
    if (done.length === 0) throw new Error("The import makes no progress");
    const saved = await client.query(
      `UPDATE page_import_item i
          SET step = r.step, executed = COALESCE(r.executed, i.executed),
              object_version = COALESCE(r.version, i.object_version),
              object_revision = COALESCE(r.revision, i.object_revision),
              problems = i.problems || COALESCE(r.problems, '[]')
         FROM jsonb_to_recordset($2::jsonb)
           AS r (number integer, step text, executed text, version integer, revision integer,
                 problems jsonb)
        WHERE i.import_id = $1 AND i.number = r.number`,
      [importId, JSON.stringify(done)],
    );
    // The policies leave out rows without an error. Whoever just lost the permission must not create
    // a page whose next step is not kept.
    if (saved.rowCount !== done.length) {
      throw new Error("Not every step of the import could be kept");
    }
    await enqueuePageImport(client, actor, {
      id: importId,
      version: job.version,
    });
  });
}

/** In bytes of Markdown, because all of one part is converted at once. */
const CONTENT_BYTES = 500_000;

/** The next entries of the first step that is still open, done when nothing is left. */
async function selectPart(
  client: PoolClient,
  importId: string,
): Promise<{ step: Step; items: Item[] }> {
  // The Markdown files last and apart: a page reads the content that such a file takes along.
  const open = await client.query<{
    number: number;
    step: "object" | "content" | "original";
    overwrite: boolean;
  }>(
    `SELECT t.number, CASE WHEN t.kind = 'original' THEN t.kind ELSE t.step END AS step, t.overwrite
       FROM page_import_item t JOIN page_import i ON i.id = t.import_id
      WHERE i.id = $1 AND t.step <> 'done' AND (t.kind <> 'original' OR i.keep_originals)
      ORDER BY t.kind = 'original', t.step = 'content', t.number LIMIT $2`,
    [importId, PART],
  );
  const part = nextPart(open.rows);
  if (!part) return { step: "done", items: [] };
  const { rows: items } = await client.query<Item>(
    `SELECT t.number, t.kind, t.path, p.path AS "parentPath", t.title, t.sha256,
            t.error IS NOT NULL AS "hasError", COALESCE(t.links->'targets', '[]') AS targets,
            CASE WHEN c.storage_key IS NOT NULL THEN json_build_object(
              'storageKey', c.storage_key, 'size', c.size, 'sha256', c.sha256) END AS content,
            t.symbol, CASE WHEN s.storage_key IS NOT NULL THEN json_build_object(
              'storageKey', s.storage_key, 'size', s.size, 'sha256', s.sha256) END AS "symbolImage", t.review,
            t.outcome, t.result->'labels' AS labels, t.result->>'type' AS type,
            t.result->'customFields' AS "customFields", COALESCE(t.result->'changes', '[]') AS changes,
            COALESCE((t.result->>'isUnfilled')::boolean, false) AS "isUnfilled",
            t.result->>'blockedBy' AS "blockedBy", t.result->>'objectId' AS "objectId",
            t.result->>'parentId' AS "seenParentId", t.object_version AS version,
            t.object_revision AS revision, t.overwrite, t.executed,
            (SELECT o.page_id FROM page_import_origin o
              WHERE o.place_id = i.place_id AND o.source = i.source AND o.kind = t.kind
                AND o.path = t.path) AS "pageId"
       FROM page_import i JOIN page_import_item t ON t.import_id = i.id
       LEFT JOIN page_import_item p ON p.import_id = i.id AND p.number = t.parent_number
       LEFT JOIN page_import_content c ON c.import_id = i.id AND c.path = t.content_path
       LEFT JOIN page_import_content s ON s.import_id = i.id AND s.path = t.symbol->>'image'
      WHERE i.id = $1 AND t.number = ANY ($2::integer[]) ORDER BY t.number`,
    [importId, part.numbers],
  );
  if (part.step !== "content") return { step: "object", items };
  let bytes = 0;
  const rest = items.findIndex(({ content }, i) => {
    bytes += content?.size ?? 0;
    return i > 0 && bytes > CONTENT_BYTES;
  });
  return { step: part.step, items: rest < 0 ? items : items.slice(0, rest) };
}

/** Of a content that lies in the storage, null when it does not any more. */
async function readContentType(content: StoredContent): Promise<string | null> {
  try {
    return await withContent(content, async (stream) => {
      const start: Buffer[] = [];
      let size = 0;
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        start.push(chunk);
        size += chunk.length;
        if (size >= SNIFFED_BYTES) break;
      }
      return detectContentType(Buffer.concat(start).subarray(0, SNIFFED_BYTES));
    });
  } catch (error) {
    if (error instanceof StorageNotFoundError) return null;
    throw error;
  }
}

/** The content of a page that is to be overwritten, null when it cannot be read. */
async function readDisplaced(
  actor: Actor,
  pageId: string,
): Promise<PageState | null> {
  try {
    const read = await readPageState(actor, pageId);
    return read.status === "ok" ? read.state : null;
  } catch (error) {
    if (!(error instanceof ConversionError)) throw error;
    if (error.code === "conversion_busy") throw error;
    return null;
  }
}

async function prepareObjects(
  { actor }: PageImportJob,
  items: Item[],
): Promise<Apply> {
  const contentTypes = new Map<number, string | null>();
  const states = new Map<number, PageState | null>();
  const images = new Map<number, Buffer | null>();
  for (const item of items) {
    const { number, kind, content, objectId, outcome, overwrite } = item;
    if (item.symbolImage && outcome === "new") {
      images.set(number, await readSymbolImage(item.symbolImage));
    }
    if (kind !== "page") {
      if (content && (overwrite || outcome === "new")) {
        contentTypes.set(number, await readContentType(content));
      }
    } else if (overwrite) {
      states.set(number, await readDisplaced(actor, objectId!));
    }
  }
  return async (run) => {
    const done: Done[] = [];
    // One after the other: a page can be the parent of the next one.
    for (const item of items) {
      const { number } = item;
      done.push(
        item.kind === "page"
          ? await takePage(
              run,
              item,
              states.get(number) ?? null,
              images.get(number) ?? null,
            )
          : await takeFile(run, item, contentTypes.get(number) ?? null),
      );
    }
    return done;
  };
}

/** What an earlier import wrote for a page or file. */
type Origin = WrittenPage & { objectId: string };
export type PageOrigin = Origin;

/** Null when there is none, or none that the actor may know of. */
export async function selectOrigin(
  { client, place }: Run,
  kind: PageImportKind,
  path: string,
): Promise<Origin | null> {
  const { rows } = await client.query<Origin>(
    `SELECT COALESCE(page_id, file_id) AS "objectId", title,
            ARRAY(SELECT l.id FROM label l
                   WHERE l.id = ANY (COALESCE(o.label_ids, ${legacyLabelsSql("o.type_id")}))
                   ORDER BY l.id)::text[] AS labels,
            field_values AS "customFields", parent_id AS "parentId", revision, sha256, links
       FROM page_import_origin o
      WHERE place_id = $1 AND source = $2 AND kind = $3 AND path = $4`,
    [place.placeId, place.source, kind, path],
  );
  return rows[0] ?? null;
}

/** The page under which one of the source belongs now, or why there is none. */
export async function parentOf(
  run: Run,
  { parentPath }: Item,
): Promise<
  { id: string | null } | { problem: "parent_missing" | "parent_trashed" }
> {
  const { client, place, parentId } = run;
  if (parentPath === null) {
    if (parentId && !(await isPageOf(client, place.placeId, parentId))) {
      throw new PageImportFailure("parent_missing");
    }
    return { id: parentId };
  }
  const parent = await selectOrigin(run, "page", parentPath);
  if (!parent) return { problem: "parent_missing" };
  return (await isPageOf(client, place.placeId, parent.objectId))
    ? { id: parent.objectId }
    : { problem: "parent_trashed" };
}

/** Why something new does not come although its preview was made, null when it may. */
const refusalOf = ({ outcome, blockedBy }: Item): PageProblemCode | null =>
  outcome === "new"
    ? null
    : outcome === "invalid"
      ? (blockedBy ?? "content_error")
      : // It has left the place or was deleted for good, and the preview only names what differed.
        "stale_preview";

async function takePage(
  run: Run,
  item: Item,
  state: PageState | null,
  image: Buffer | null,
): Promise<Done> {
  const { client } = run;
  const { number, hasError } = item;
  const origin = await selectOrigin(run, "page", item.path);
  if (!origin) {
    const refusal = refusalOf(item);
    return refusal ? rejected(number, refusal) : addPage(run, item, image);
  }
  const { objectId } = origin;
  const now = (await selectCurrent(client, [objectId])).get(objectId);
  if (!now) return { number, step: "done", executed: "trashed" };
  if (item.overwrite && run.mayOverwrite) {
    return overwritePage(run, item, origin, state);
  }
  const refused = (isRefused: boolean) =>
    isRefused ? [problem("forbidden")] : [];
  if (item.isUnfilled && isUnfilled(item, now, origin)) {
    const hasMore = item.changes.some(({ field }) => field !== "content");
    return {
      number,
      step: "content",
      executed: "filled",
      version: now.version,
      revision: now.revision!,
      problems: refused(item.overwrite && hasMore),
    };
  }
  return {
    number,
    step: "done",
    executed: "unchanged",
    problems: hasError
      ? [problem("content_error", "content")]
      : refused(item.overwrite),
  };
}

const rejected = (number: number, code: PageProblemCode): Done => ({
  number,
  step: "done",
  executed: "rejected",
  problems: [problem(code)],
});

async function addPage(
  run: Run,
  item: Item,
  image: Buffer | null,
): Promise<Done> {
  const { client, actor, place } = run;
  const { number, title, hasError } = item;
  const parent = await parentOf(run, item);
  if ("problem" in parent) return rejected(number, parent.problem);
  const created = await createPage(
    actor,
    { kind: place.kind, id: place.placeId },
    {
      title,
      labels: item.labels ?? undefined,
      type: item.type,
      // What cannot be chosen any more since the preview stays out, and is told below.
      copiedFields: item.customFields ?? undefined,
      parentId: parent.id,
    },
  );
  if (created.status === "invalid") {
    return rejected(
      number,
      created.field === "title" ? "invalid_title" : "invalid_type",
    );
  }
  if (created.status === "restricted") return rejected(number, "restricted");
  if (created.status !== "created") {
    throw new Error("The page could not be created");
  }
  const { id, version, revision, type, parentId } = created.page;
  // Without a checksum: that comes with the content.
  await client.query(
    `INSERT INTO page_import_origin
       (workspace_id, place_id, source, kind, path, page_id, title, type_id, parent_id, revision, label_ids,
        field_values)
     VALUES ($1, $2, $3, 'page', $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      place.workspaceId,
      place.placeId,
      place.source,
      item.path,
      id,
      created.page.title,
      type,
      parentId,
      revision,
      created.page.labels,
      JSON.stringify(created.page.customFields),
    ],
  );
  if (item.symbol) {
    await addSymbol(actor, { kind: "page", id }, item.symbol, image);
  }
  if (item.review) await addPageReview(actor, id, item.review);
  return {
    number,
    step: item.sha256 !== null && !hasError ? "content" : "done",
    executed: "created",
    version,
    revision,
    problems: [
      ...(hasError ? [problem("content_error", "content")] : []),
      ...(differingFields(item.customFields ?? {}, created.page.customFields)
        .length > 0
        ? [problem("invalid_value", "customFields")]
        : []),
    ],
  };
}

export const updatePageOrigin = (
  { client, place }: Run,
  path: string,
  written: Pick<WrittenPage, "title" | "labels" | "customFields" | "parentId">,
) =>
  client.query(
    `UPDATE page_import_origin SET title = $4, label_ids = $5::uuid[], parent_id = $6, field_values = $7, updated_at = now(),
            type_id = ${typeSql("page_import_origin.workspace_id", "$5::uuid[]")}
      WHERE place_id = $1 AND source = $2 AND kind = 'page' AND path = $3`,
    [
      place.placeId,
      place.source,
      path,
      written.title,
      written.labels,
      written.parentId,
      JSON.stringify(written.customFields),
    ],
  );

async function takeFile(
  run: Run,
  item: Item,
  contentType: string | null,
): Promise<Done> {
  const { client, place } = run;
  const { number, kind, path, title, sha256, content } = item;
  const origin = await selectOrigin(run, kind, path);
  if (!origin) {
    const refusal = refusalOf(item);
    if (refusal) return rejected(number, refusal);
    const { rows } = await client.query<{ taken: boolean }>(
      "SELECT app.page_origin_is_taken($1, $2, $3, $4) AS taken",
      [place.placeId, place.source, kind, path],
    );
    // A file of somebody else that nobody sees yet, or no longer. Nothing may tell that it exists.
    if (rows[0]!.taken) return rejected(number, "unavailable");
    if (!content || contentType === null) {
      return rejected(number, "content_missing");
    }
    const target =
      place.kind === "project"
        ? { projectId: place.placeId, name: title }
        : { teamspaceId: place.placeId, name: title };
    const released = await releaseContent(run, content, contentType, target);
    if (released.status === "invalid") return rejected(number, "invalid_title");
    if (released.status !== "released") {
      throw new Error("The file could not be created");
    }
    const { file } = released;
    await client.query(
      `INSERT INTO page_import_origin
         (workspace_id, place_id, source, kind, path, file_id, title, sha256)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        place.workspaceId,
        place.placeId,
        place.source,
        kind,
        path,
        file.id,
        file.name,
        sha256,
      ],
    );
    return { number, step: "done", executed: "created", version: file.version };
  }

  const keep = (problems: PageProblem[]): Done => ({
    number,
    step: "done",
    executed: "unchanged",
    problems,
  });
  if (!item.overwrite) {
    return keep(item.hasError ? [problem("content_error", "content")] : []);
  }
  if (!run.mayOverwrite) return keep([problem("forbidden")]);
  if (!content || contentType === null) {
    return keep([problem("content_missing", "content")]);
  }
  if (origin.objectId !== item.objectId) return keep([problem("conflict")]);
  const released = await releaseContent(run, content, contentType, {
    fileId: origin.objectId,
    version: item.version!,
    name: title,
  });
  if (released.status !== "released") return keep([problem("conflict")]);
  const { file } = released;
  await client.query(
    `UPDATE page_import_origin SET title = $5, sha256 = $6, updated_at = now()
      WHERE place_id = $1 AND source = $2 AND kind = $3 AND path = $4`,
    [place.placeId, place.source, kind, path, file.name, sha256],
  );
  return {
    number,
    step: "done",
    executed: "overwritten",
    version: file.version,
  };
}

/**
 * Turns a content of the import into a version of a file, by the last step of an upload and without
 * a copy: the content leaves the import.
 */
async function releaseContent(
  { client, actor, place }: Run,
  { storageKey, size, sha256 }: StoredContent,
  contentType: string,
  target: UploadTarget,
) {
  const { workspaceId, placeId, kind } = place;
  await registerKeys(
    client,
    actor,
    {
      workspaceId,
      projectId: kind === "project" ? placeId : null,
      teamspaceId: kind === "teamspace" ? placeId : null,
      personalId: null,
    },
    [storageKey],
  );
  const released = await releaseUpload(
    actor,
    { storageKey, target },
    { size, sha256, contentType },
  );
  // Whichever of the two is left keeps the content.
  await client.query(
    `DELETE FROM ${released.status === "released" ? "page_import_content" : "file_upload"}
      WHERE storage_key = $1`,
    [storageKey],
  );
  return released;
}

export type PageExecutionItem = Pick<
  PagePreviewItem,
  | "number"
  | "kind"
  | "path"
  | "parent"
  | "title"
  | "sourceLabels"
  | "labels"
  | "customFields"
  | "droppedFields"
  | "sourceType"
  | "type"
  | "error"
  | "notes"
  | "noteCount"
> & {
  /** Null while it is still to come. */
  result: PageExecutionResult | null;
  objectId: string | null;
  problems: PageProblem[];
  /** How it compares with the source at the end of the execution, null before. */
  outcome: ReconciledPageOutcome | null;
  changes: Difference[] | null;
  openLinks: UnresolvedLink[] | null;
  openLinkCount: number | null;
};
export type PageExecutionField = keyof PageExecutionItem;

const ITEM_SQL: Record<PageExecutionField, string> = {
  ...SOURCE_SQL,
  result: "t.executed",
  objectId: `(SELECT COALESCE(o.page_id, o.file_id) FROM page_import_origin o
               WHERE o.place_id = i.place_id AND o.source = i.source AND o.kind = t.kind
                 AND o.path = t.path)`,
  problems: "t.problems",
  outcome: "t.comparison->'outcome'",
  changes: "t.comparison->'changes'",
  openLinks: "t.comparison->'openLinks'",
  openLinkCount: "t.comparison->'openLinkCount'",
};
/** What makes an entry worth a look, by a SQL condition. */
const FINDING_SQL = {
  problems: "t.problems <> '[]'",
  links: "COALESCE((t.comparison->>'openLinkCount')::integer, 0) > 0",
  notes: "t.notes IS NOT NULL AND jsonb_array_length(t.notes->'items') > 0",
};
export type PageExecutionFinding = keyof typeof FINDING_SQL;

/** What became of the pages and files, also while the import is being executed. */
export const listPageExecution = (
  actor: Actor,
  importId: string,
  input: PageItemQuery & {
    kind?: PageImportKind;
    result?: PageExecutionResult;
    outcome?: ReconciledPageOutcome;
    finding?: PageExecutionFinding;
    fields: readonly PageExecutionField[];
  },
): Promise<PageItemPage<Partial<PageExecutionItem>>> =>
  listPageItems(actor, importId, input, {
    fields: Object.fromEntries(input.fields.map((f) => [f, ITEM_SQL[f]])),
    shown: EXECUTION_SHOWN_SQL,
    filters: [
      { by: "t.kind", value: input.kind },
      { by: "t.executed", value: input.result },
      { by: "t.comparison->>'outcome'", value: input.outcome },
      {
        by: input.finding ? `(${FINDING_SQL[input.finding]})::text` : "",
        value: input.finding && "true",
      },
    ],
  });
