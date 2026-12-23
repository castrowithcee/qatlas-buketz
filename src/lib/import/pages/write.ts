import type { PoolClient } from "pg";
import {
  lockEditable,
  lockHead,
  prepareContent,
  storeContent,
  type PreparedChange,
} from "@/lib/pages";
import { ConversionError, linkDocuments } from "@/lib/pages/collab";
import { StorageNotFoundError } from "@/lib/storage";
import {
  problem,
  selectOrigin,
  type Apply,
  type Done,
  type Item,
  type Run,
} from "./execute";
import { whileCurrent, type PageImportJob } from "./job";
import type { LinkedDocument, LinkInput } from "./linked";
import { readMarkdown } from "./read";
import { resolveTargets } from "./resolve";
import type { PageProblem, PageProblemCode } from "./rules";

/**
 * The step of the execution that writes the contents of pages, once all pages and files are there. A
 * content is a change like any other, so whoever has the page open sees it come. It is only written
 * to a page whose content nobody has changed since the import found or created it.
 */

/** A content for the transaction, or why there is none. */
type Ready =
  | {
      change: PreparedChange;
      /** What the links became, for the origin of the page. */
      links: Record<string, string | null>;
    }
  | { code: PageProblemCode };

const CONTENT = "content";
const failed = (code: PageProblemCode): Ready => ({ code });

/** Null when the import no longer waits for this job. */
export async function prepareContents(
  job: PageImportJob,
  items: Item[],
): Promise<Apply | null> {
  const read = await whileCurrent(job, async (client, place) => ({
    collection: await selectCollection(client, job.importId),
    ids: await resolveTargets(
      client,
      place,
      new Set(items.flatMap(({ targets }) => targets.map(({ key }) => key))),
    ),
  }));
  if (!read) return null;
  const { collection, ids } = read;

  const ready = new Map<number, Ready>();
  const documents: (LinkInput["documents"][number] & { number: number })[] = [];
  const linked = new Map<number, LinkedDocument>();
  for (const { number, path, sha256, content } of items) {
    // Overwritten with what the source says now: nothing.
    if (sha256 === null) {
      linked.set(number, { ok: true, markdown: "", asCode: false });
      continue;
    }
    const text = content && (await readStored(content));
    if (typeof text === "string") {
      documents.push({ number, origin: path, text });
    } else ready.set(number, text ?? failed("content_missing"));
  }
  const results = await link({ ...collection, documents, ids });
  documents.forEach(({ number }, i) => linked.set(number, results[i]!));

  for (const { number, pageId, revision, targets } of items) {
    const document = linked.get(number);
    if (!document) continue;
    if (!document.ok) {
      ready.set(number, failed("content_error"));
      continue;
    }
    const { markdown, asCode } = document;
    const links = Object.fromEntries(
      targets.map(({ key }) => [key, asCode ? null : (ids.get(key) ?? null)]),
    );
    const change =
      pageId === null
        ? "conflict"
        : await convert(job, pageId, revision!, markdown);
    ready.set(
      number,
      typeof change === "string" ? failed(change) : { change, links },
    );
  }
  return async (run) => {
    const done: Done[] = [];
    for (const item of items) {
      done.push(...(await writeContent(run, item, ready.get(item.number)!)));
    }
    return done;
  };
}

/** The pages and files of the collection, as its links name them. */
async function selectCollection(
  client: PoolClient,
  importId: string,
): Promise<Pick<LinkInput, "pages" | "files">> {
  const { rows } = await client.query<{
    kind: "page" | "file";
    path: string;
    source: string | null;
  }>(
    // The path that a Markdown file has in the collection stands at its own entry.
    `SELECT t.kind, t.path, o.path AS source
       FROM page_import_item t
       LEFT JOIN page_import_item o
         ON o.import_id = t.import_id AND o.kind = 'original' AND o.content_path = t.content_path
      WHERE t.import_id = $1 AND t.kind <> 'original'
      ORDER BY t.number`,
    [importId],
  );
  return {
    pages: rows.flatMap(({ kind, path, source }) =>
      kind === "page"
        ? { origin: path, source, name: path.slice(path.lastIndexOf("/") + 1) }
        : [],
    ),
    files: rows.flatMap(({ kind, path }) => (kind === "file" ? { path } : [])),
  };
}

/** The text, or why there is none. */
async function readStored(
  content: NonNullable<Item["content"]>,
): Promise<string | Ready> {
  try {
    const text = await readMarkdown(content);
    return typeof text === "string" ? text : failed("content_error");
  } catch (error) {
    if (error instanceof StorageNotFoundError) return failed("content_missing");
    throw error;
  }
}

/** Whether a conversion was given up because of what it was to convert. */
const isUnconvertible = (error: unknown) =>
  error instanceof ConversionError && error.code !== "conversion_busy";

/** One document that brings the conversion down says nothing about the others. */
async function link(input: LinkInput): Promise<LinkedDocument[]> {
  if (input.documents.length === 0) return [];
  try {
    return await linkDocuments(input);
  } catch (error) {
    if (!isUnconvertible(error)) throw error;
    if (input.documents.length === 1) return [{ ok: false }];
    const results: LinkedDocument[] = [];
    for (const document of input.documents) {
      results.push(...(await link({ ...input, documents: [document] })));
    }
    return results;
  }
}

/** The change of the page to the content, or why there is none. */
async function convert(
  { actor }: PageImportJob,
  pageId: string,
  revision: number,
  markdown: string,
): Promise<PreparedChange | PageProblemCode> {
  try {
    const result = await prepareContent(actor, pageId, {
      revision,
      markdown,
      // Whoever chose to overwrite the page wants what the source says.
      allowLoss: "all",
    });
    switch (result.status) {
      case "prepared":
        return result.prepared;
      case "not_found":
        return "trashed";
      case "forbidden":
      case "revision_expired":
      case "unknown_revision":
        return "conflict";
      default:
        return "content_error";
    }
  } catch (error) {
    if (isUnconvertible(error)) return "content_error";
    throw error;
  }
}

/** Empty when the page has to be converted once more, because a target went away just now. */
async function writeContent(
  run: Run,
  { number, path, sha256, revision, pageId, executed }: Item,
  ready: Ready,
): Promise<Done[]> {
  const { client, actor, place } = run;
  const end = (problems: PageProblem[] = []): Done[] => [
    { number, step: "done", problems },
  ];
  const origin = await selectOrigin(run, "page", path);
  const isOverwritten = executed === "overwritten";
  // Another import from this source was faster.
  if (origin && !isOverwritten && origin.sha256 === sha256) return end();
  if ("code" in ready) return end([problem(ready.code, CONTENT)]);
  if (isOverwritten && !run.mayOverwrite) {
    return end([problem("forbidden", CONTENT)]);
  }
  if (!origin || origin.objectId !== pageId) {
    return end([problem("conflict", CONTENT)]);
  }
  const access = await lockEditable(client, pageId);
  if (access.status !== "ok") return end([problem("trashed", CONTENT)]);
  if ((await lockHead(client, pageId)).revision !== revision) {
    return end([problem("conflict", CONTENT)]);
  }
  const stored = await storeContent(actor, pageId, ready.change);
  if (stored.status === "unknown_target") return [];
  if (stored.status !== "stored") {
    return end([problem("content_error", CONTENT)]);
  }
  await client.query("SELECT app.mute_page_content($1)", [pageId]);
  await client.query(
    `UPDATE page_import_origin SET sha256 = $4, revision = $5, links = $6, updated_at = now()
      WHERE place_id = $1 AND source = $2 AND kind = 'page' AND path = $3`,
    [
      place.placeId,
      place.source,
      path,
      sha256,
      stored.revision,
      JSON.stringify(ready.links),
    ],
  );
  return [{ number, step: "done", revision: stored.revision }];
}
