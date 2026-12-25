import { buffer } from "node:stream/consumers";
import type { PoolClient } from "pg";
import { withoutMentions } from "@/lib/notifications/text-mentions";
import {
  lockWritable,
  lockHead,
  prepareBlocks,
  prepareContent,
  storeContent,
  type PreparedChange,
} from "@/lib/pages";
import { ConversionError, linkDocuments } from "@/lib/pages/collab";
import { StorageNotFoundError } from "@/lib/storage";
import { withContent } from "../archive";
import {
  problem,
  selectOrigin,
  type Apply,
  type Done,
  type Item,
  type Run,
} from "./execute";
import { fillTargets } from "./archive-targets";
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
    collection:
      place.format === "markdown" &&
      (await selectCollection(client, job.importId)),
    ids: await resolveTargets(
      client,
      place,
      new Set(items.flatMap(({ targets }) => targets.map(({ key }) => key))),
    ),
  }));
  if (!read) return null;
  const { collection, ids } = read;
  const ready = collection
    ? await convertMarkdown(job, items, collection, ids)
    : await convertArchive(job, items, ids);
  return async (run) => {
    const done: Done[] = [];
    for (const item of items) {
      done.push(...(await writeContent(run, item, ready.get(item.number)!)));
    }
    return done;
  };
}

type Ids = ReadonlyMap<string, string>;
const linksOf = (targets: Item["targets"], ids: Ids) =>
  Object.fromEntries(targets.map(({ key }) => [key, ids.get(key) ?? null]));

/** The contents that readPageArchive has checked and stored. */
async function convertArchive(
  { actor }: PageImportJob,
  items: Item[],
  ids: Ids,
): Promise<Map<number, Ready>> {
  const ready = new Map<number, Ready>();
  for (const { number, content, pageId, revision, targets } of items) {
    const json = content && (await stored(() => readText(content)));
    if (typeof json !== "string") {
      ready.set(number, json ?? failed("content_missing"));
      continue;
    }
    const change =
      pageId === null
        ? "conflict"
        : await prepared(() =>
            prepareBlocks(actor, pageId, {
              revision: revision!,
              ...fillTargets(json, targets, ids),
            }),
          );
    ready.set(
      number,
      typeof change === "string"
        ? failed(change)
        : { change, links: linksOf(targets, ids) },
    );
  }
  return ready;
}

const readText = (content: NonNullable<Item["content"]>) =>
  withContent(content, async (stream) => (await buffer(stream)).toString());

async function convertMarkdown(
  job: PageImportJob,
  items: Item[],
  collection: Pick<LinkInput, "pages" | "files">,
  ids: Ids,
): Promise<Map<number, Ready>> {
  const ready = new Map<number, Ready>();
  const documents: (LinkInput["documents"][number] & { number: number })[] = [];
  const linked = new Map<number, LinkedDocument>();
  for (const { number, path, sha256, content } of items) {
    // Overwritten with what the source says now: nothing.
    if (sha256 === null) {
      linked.set(number, { ok: true, markdown: "", asCode: false });
      continue;
    }
    const text =
      content &&
      (await stored(async () => {
        const read = await readMarkdown(content);
        return typeof read === "string" ? read : failed("content_error");
      }));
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
    const links = linksOf(targets, asCode ? new Map() : ids);
    const change =
      pageId === null
        ? "conflict"
        : await prepared(() =>
            prepareContent(job.actor, pageId, {
              revision: revision!,
              markdown,
              // Whoever chose to overwrite the page wants what the source says.
              allowLoss: "all",
            }),
          );
    ready.set(
      number,
      typeof change === "string" ? failed(change) : { change, links },
    );
  }
  return ready;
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

/** What read gives, or why the storage has nothing to read. */
async function stored<T>(read: () => Promise<T>): Promise<T | Ready> {
  try {
    return await read();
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
async function prepared(
  prepare: () => ReturnType<typeof prepareContent>,
): Promise<PreparedChange | PageProblemCode> {
  try {
    const result = await prepare();
    switch (result.status) {
      case "prepared":
        return result.prepared;
      case "not_found":
        return "trashed";
      case "restricted":
      case "locked":
        return result.status;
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
  const access = await lockWritable(client, pageId);
  if (access.status === "restricted" || access.status === "locked") {
    return end([problem(access.status, CONTENT)]);
  }
  if (access.status !== "ok") return end([problem("trashed", CONTENT)]);
  if ((await lockHead(client, pageId)).revision !== revision) {
    return end([problem("conflict", CONTENT)]);
  }
  const written = await withoutMentions(client, () =>
    storeContent(actor, pageId, ready.change),
  );
  if (written.status === "unknown_target") return [];
  if (written.status !== "stored") {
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
      written.revision,
      JSON.stringify(ready.links),
    ],
  );
  return [{ number, step: "done", revision: written.revision }];
}
