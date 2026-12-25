import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { openPage, type Target } from "./collab";
import { prepareBlocks } from "./content-import";
import { selectRevision } from "./content-sql";
import {
  checkEditable,
  storeContent,
  type ContentRefusal,
  type StoreContentResult,
} from "./content-write";
import { putAtEnd, takeOut } from "./embed-blocks";
import {
  EMBEDDABLE,
  type EmbeddingReach,
  type ShownKind,
  type ShownObject,
} from "./embeddable";
import type { Page } from "./format/types";
import { UUID } from "./read";

/**
 * Showing something that is there already on a page, from outside of its editor. The page gets the same
 * block that its editor would make and nothing is copied. It gives nobody access.
 */

type Source = {
  id: string;
  name: string;
  placeId: string;
  workspaceId: string;
  contentType: string | null;
};
/** Row level security leaves only what the actor sees. */
const SOURCE_SQL: Record<ShownKind, string> = {
  board: `SELECT b.id, b.name, b.place_id AS "placeId", b.workspace_id AS "workspaceId", NULL AS "contentType"
    FROM board b WHERE b.id = $1 AND b.deleted_at IS NULL`,
  file: `SELECT f.id, f.name, f.place_id AS "placeId", f.workspace_id AS "workspaceId", v.content_type AS "contentType"
    FROM file f LEFT JOIN file_version v ON v.file_id = f.id AND v.number = f.version WHERE f.id = $1`,
};
async function selectSource(
  client: PoolClient,
  { kind, id }: ShownObject,
): Promise<Source | undefined> {
  if (!UUID.test(id)) return undefined;
  const { rows } = await client.query<Source>(SOURCE_SQL[kind], [id]);
  return rows[0];
}

const ATTEMPTS = 3;

/** Whether what the change relies on was changed by somebody else meanwhile. */
const isOvertaken = (result: ContentRefusal | StoreContentResult) =>
  result.status === "revision_expired" ||
  (result.status === "refused" && result.error.code === "block_conflict");

/** Stores what `edit` makes of the current content, joined with what others write at the same time. */
async function editPage(
  actor: Actor,
  pageId: string,
  newTargets: Target[],
  edit: (page: Page) => Page | null,
): Promise<ContentRefusal | StoreContentResult | { status: "unchanged" }> {
  for (let attempt = 1; ; attempt++) {
    const read = await withActingAccount(actor, async (client) => {
      const access = await checkEditable(client, pageId);
      if (access.status !== "ok") return access;
      const stored = await selectRevision(client, pageId);
      return stored
        ? { status: "ok" as const, stored }
        : { status: "not_found" as const };
    });
    if (read.status !== "ok") return read;
    const { current: revision, source } = read.stored;
    const opened = source && (await openPage(source));
    if (!opened?.ok) throw new Error("The stored page cannot be read");
    const next = edit(JSON.parse(new TextDecoder().decode(opened.page)));
    if (!next) return { status: "unchanged" };
    const prepared = await prepareBlocks(actor, pageId, {
      revision,
      json: JSON.stringify(next),
      newTargets,
    });
    const result =
      prepared.status === "prepared"
        ? await storeContent(actor, pageId, prepared.prepared)
        : prepared;
    if (attempt === ATTEMPTS || !isOvertaken(result)) return result;
  }
}

export type EmbedRefusal = {
  /** `forbidden` and `page_not_found` are about the page, `not_found` about what it should show. */
  status:
    | "page_not_found"
    | "forbidden"
    | "not_found"
    | "other_workspace"
    | "page_too_large"
    | "not_possible";
};

function refuse(
  result: Exclude<ContentRefusal | StoreContentResult, { status: "stored" }>,
): EmbedRefusal {
  switch (result.status) {
    case "not_found":
      return { status: "page_not_found" };
    case "forbidden":
      return { status: "forbidden" };
    case "unknown_target":
      return { status: "not_found" };
    case "refused":
      if (result.error.code === "page_too_large") {
        return { status: "page_too_large" };
      }
  }
  return { status: "not_possible" };
}

export type EmbedResult =
  | {
      status: "embedded";
      name: string;
      page: string;
      /** The IDs of what is new on the page, for takeFromPage. */
      blocks: string[];
      reach: EmbeddingReach | null;
    }
  | EmbedRefusal;

/** Shows the object at the end of the page. Throws a ConversionError when there is no time for that. */
export async function embedInPage(
  actor: Actor,
  pageId: string,
  object: ShownObject,
): Promise<EmbedResult> {
  if (!UUID.test(pageId)) return { status: "page_not_found" };
  const read = await withActingAccount(actor, async (client) => {
    const access = await checkEditable(client, pageId);
    if (access.status !== "ok") return refuse(access);
    const source = await selectSource(client, object);
    if (!source) return { status: "not_found" as const };
    if (source.workspaceId !== access.workspaceId) {
      return { status: "other_workspace" as const };
    }
    const { rows } = await client.query<{ title: string }>(
      "SELECT title FROM page WHERE id = $1",
      [pageId],
    );
    return { status: "ok" as const, source, title: rows[0]!.title };
  });
  if (read.status !== "ok") return read;
  const { source, title } = read;
  const { kind } = object;
  let blocks: string[] = [];
  const result = await editPage(
    actor,
    pageId,
    [{ kind, id: source.id }],
    (page) => {
      const next = putAtEnd(page, EMBEDDABLE[kind].block(source));
      blocks = next.blocks;
      return next.page;
    },
  );
  if (result.status === "unchanged") throw new Error("Nothing was embedded");
  if (result.status !== "stored") return refuse(result);
  const reach = await readEmbeddingReach(actor, pageId, object);
  return { status: "embedded", name: source.name, page: title, blocks, reach };
}

/**
 * Whether everybody who sees the page also sees the object on it, without a name or a number. Null for
 * who may not edit the page or does not see the object.
 */
export function readEmbeddingReach(
  actor: Actor,
  pageId: string,
  object: ShownObject,
): Promise<EmbeddingReach | null> {
  if (!UUID.test(pageId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const source = await selectSource(client, object);
    if (!source) return null;
    const { rows } = await client.query<{ reach: EmbeddingReach | null }>(
      "SELECT app.embedding_reach($1, $2, $3) AS reach",
      [pageId, source.placeId, EMBEDDABLE[object.kind].opensWithPage],
    );
    return rows[0]!.reach;
  });
}

/**
 * Takes back what embedInPage put there, wherever it stands by now, and nothing else. `gone`: somebody
 * has done so already. Seeing the object is not needed for it.
 */
export async function takeFromPage(
  actor: Actor,
  pageId: string,
  { kind, id }: ShownObject,
  blocks: string[],
): Promise<{ status: "taken" } | { status: "gone" } | EmbedRefusal> {
  if (!UUID.test(pageId)) return { status: "page_not_found" };
  const target = { kind, id: id.toLowerCase() };
  const result = await editPage(actor, pageId, [], (page) =>
    takeOut(page, blocks, target),
  );
  if (result.status === "unchanged") return { status: "gone" };
  return result.status === "stored" ? { status: "taken" } : refuse(result);
}
