import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { normalizeBoardName, type BoardPlace } from "@/lib/boards";
import { placeBoard } from "@/lib/boards/duplicate";
import { BoardDocument } from "@/lib/boards/format";
import { selectActive } from "@/lib/catalogs";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import {
  areCurrent,
  discardCopies,
  recordCopies,
  releaseCopies,
  type FileCopy,
} from "@/lib/files";
import { withTemplateFiles } from "@/lib/files/in-template";
import { bringPageValues } from "@/lib/fields/page-values";
import type { FieldValues } from "@/lib/fields/values";
import { withoutMentions } from "@/lib/notifications/text-mentions";
import {
  checkWritable,
  lockHead,
  mayAddBelow,
  normalizePageTitle,
  prepareBlocks,
  prepareNewBlocks,
  storePrepared,
  UNTITLED_PAGE,
  type Access,
  type Locked,
  type NewContent,
  type PagePlace,
  type PreparedChange,
} from "@/lib/pages";
import { ConversionError, openPage, type Target } from "@/lib/pages/collab";
import { selectRevision } from "@/lib/pages/content-sql";
import { toJson } from "@/lib/import/pages/archive-targets";
import type { Page } from "@/lib/pages/format/types";
import { isPageOf } from "@/lib/pages/read";
import {
  createPage,
  finish,
  selectTitle,
  updateTitle,
} from "@/lib/pages/write";
import { saveVersion } from "@/lib/pages/version-save";
import {
  checkTarget,
  lockPlaces,
  type TargetRefusal,
} from "@/lib/places/target";
import { addSymbol, getSymbolForExport } from "@/lib/symbols";
import { copyAll, releaseTemplateCopies, type FilesRefusal } from "./files";
import { keyOf, selectOutside } from "./outside";
import {
  parentKindOf,
  type BoardPart,
  type PagePart,
  type Part,
} from "./parts";
import { selectStored, type StoredTemplate } from "./read";
import { relinkAddress, relinkPart, targetsOf } from "./relink";
import { isPlaceTemplate, type TemplateKind } from "./rules";
import { UUID } from "./shared";

/**
 * Making new pages or a new board of a template, or beginning an empty page with it. All or nothing, and new work of
 * the actor: it needs project.edit in the place, as for anything new there. The files of the template are copied. What
 * the template names outside of itself stays the same, and what the actor does not see becomes a text without a name.
 * Reading, converting and copying comes in front of the transaction.
 */

export type UseTarget =
  | {
      place: PagePlace;
      /** The page of the place below which the new ones go, null for its top. Not for a board. */
      parentId: string | null;
      /** Of the topmost page or the board, in place of the one of the template. */
      title?: string;
    }
  /** The page without content that gets the topmost page of the template and keeps its id. */
  | { pageId: string };

export type UseRefusal =
  | {
      status:
        /** There is no such template or page for the actor. */
        | "not_found"
        | "forbidden"
        | "archived"
        | "unknown_parent"
        /** The page has content already. */
        | "not_empty"
        /** Only pages go below a page or onto one, and a project or teamspace goes into no place. */
        | "wrong_kind"
        | "invalid_title"
        /** A newer version of the app has saved it, or a page of it is beyond the limits of today. */
        | "unreadable";
    }
  | Locked
  | TargetRefusal
  | FilesRefusal;

export type NewPage = Pick<
  PagePart,
  "title" | "labels" | "fields" | "symbol"
> & {
  /** Of the new page. */
  id: string;
  parentId: string | null;
  content: NewContent;
};
export type NewBoard = Pick<BoardPart, "title" | "look" | "symbol"> & {
  id: string;
  board: BoardDocument;
};
export type PreparedUse = {
  status: "prepared";
  kind: TemplateKind;
  workspaceId: string;
  template: { id: string; version: number };
  place: PagePlace;
  /** Above all new pages, null for the top of the place. */
  parentId: string | null;
  /** The existing page that gets the topmost one. */
  onto:
    (Omit<NewPage, "content" | "parentId"> & { change: PreparedChange }) | null;
  pages: NewPage[];
  boards: NewBoard[];
  copies: UsedCopies;
};
export type UsedCopies = {
  /** Of files of the template. */
  own: FileCopy[];
  /** Of files elsewhere that the template still names, such as one that was not released when it was saved. */
  outside: FileCopy[];
};

/** Whoever calls prepareFromTemplate passes these on to discardCopies in the end. */
export const copiesOf = ({ copies }: { copies: UsedCopies }): FileCopy[] => [
  ...copies.own,
  ...copies.outside,
];

/** The place of the page, if the actor can change it now. */
async function checkOnto(client: PoolClient, pageId: string) {
  const access: Access | Locked = await checkWritable(client, pageId);
  if (access.status !== "ok") return access;
  const { rows } = await client.query<PagePlace>(
    "SELECT kind, id FROM place WHERE id = $1",
    [access.placeId],
  );
  return { ...access, place: rows[0]! };
}

async function checkPlace(
  client: PoolClient,
  workspaceId: string,
  place: PagePlace | BoardPlace,
  parentId: string | null,
): Promise<UseRefusal | null> {
  const target = await checkTarget(client, workspaceId, place, []);
  if (target.status !== "ok") return target;
  if (target.archived) return { status: "archived" };
  if (parentId !== null && !(await isPageOf(client, place.id, parentId))) {
    return { status: "unknown_parent" };
  }
  return (await mayAddBelow(client, parentId))
    ? null
    : { status: "restricted" };
}

const isEmpty = (page: Page) =>
  (page.content ?? []).every(
    ({ type, content }: { type: string; content?: unknown[] }) =>
      type === "paragraph" && !content?.length,
  );

/** The current revision of a page without content. */
async function readEmpty(
  actor: Actor,
  pageId: string,
): Promise<{ status: "ok"; revision: number } | UseRefusal> {
  const stored = await withActingAccount(actor, (client) =>
    selectRevision(client, pageId),
  );
  if (!stored) return { status: "not_found" };
  const opened = stored.source && (await openPage(stored.source));
  if (!opened?.ok) return { status: "unreadable" };
  const page = JSON.parse(new TextDecoder().decode(opened.page)) as Page;
  return isEmpty(page)
    ? { status: "ok", revision: stored.current }
    : { status: "not_empty" };
}

/**
 * Everything that createFromTemplate needs. Whoever calls it passes copiesOf on to discardCopies in the end. Throws a
 * ConversionError when there is no time to convert the pages.
 */
export async function prepareFromTemplate(
  actor: Actor,
  templateId: string,
  target: UseTarget,
): Promise<PreparedUse | UseRefusal> {
  if (!UUID.test(templateId)) return { status: "not_found" };
  const pageId = "pageId" in target ? target.pageId.toLowerCase() : null;
  if (pageId !== null && !UUID.test(pageId)) return { status: "not_found" };
  const found = await withActingAccount(actor, async (client) => {
    const stored = await selectStored(client, templateId);
    if (!stored) return { status: "not_found" as const };
    const { workspaceId } = stored;
    if ("pageId" in target) {
      const access = await checkOnto(client, pageId!);
      if (access.status !== "ok") return access;
      if (access.workspaceId !== workspaceId) {
        return { status: "not_found" as const };
      }
      const { place } = access;
      const refused = await checkPlace(client, workspaceId, place, pageId);
      return (
        refused ?? { status: "ok" as const, stored, place, parentId: null }
      );
    }
    const { place } = target;
    const parentId = target.parentId?.toLowerCase() ?? null;
    if (parentId !== null && !UUID.test(parentId)) {
      return { status: "unknown_parent" as const };
    }
    const refused = await checkPlace(client, workspaceId, place, parentId);
    return refused ?? { status: "ok" as const, stored, place, parentId };
  });
  if (found.status !== "ok") return found;
  const { stored, place, parentId } = found;
  const { workspaceId, kind, version, parts } = stored;
  if (!parts) return { status: "unreadable" };
  if (
    isPlaceTemplate(kind) ||
    (kind !== "page" && (pageId !== null || parentId !== null))
  ) {
    return { status: "wrong_kind" };
  }
  const named = "title" in target ? target.title : undefined;
  const title =
    named === undefined
      ? undefined
      : (kind === "page" ? normalizePageTitle : normalizeBoardName)(named);
  if (title === null) return { status: "invalid_title" };
  const empty = pageId === null ? null : await readEmpty(actor, pageId);
  if (empty && empty.status !== "ok") return empty;

  const ids = new Map<string, string>(
    parts.map((part, i) => [
      keyOf(part),
      // The topmost one comes first.
      (i === 0 ? pageId : null) ?? randomUUID(),
    ]),
  );
  const renewed = await renewParts(
    actor,
    { ...stored, parts },
    { ids, place, seenFrom: place.id, isThere: true },
  );
  if (renewed.status !== "renewed") return renewed;
  const { copies } = renewed;
  const placed = renewed.parts.map((part, i) => ({
    ...part,
    parentId: part.parentId ?? parentId,
    ...(i === 0 && title && { title }),
  }));
  let isReady = false;
  try {
    const made = await makeParts(
      actor,
      placed,
      new Set(ids.values()),
      empty && {
        pageId: pageId!,
        revision: empty.revision,
      },
    );
    if (made.status !== "made") return made;
    isReady = true;
    return {
      status: "prepared",
      ...{ kind, workspaceId, place, parentId },
      template: { id: templateId, version },
      onto: made.onto,
      pages: made.pages,
      boards: made.boards,
      copies,
    };
  } finally {
    if (!isReady) await discardCopies(actor, copiesOf({ copies }));
  }
}

/**
 * The parts with the ids of the new objects, by which they name each other, and with copies of the files that they show.
 * ids has one for each part and gets those of the files. seenFrom: a place from which the actor looks at what is
 * outside of the template. isThere: whether the place of the new objects is there already.
 */
export async function renewParts(
  actor: Actor,
  { workspaceId, parts, files }: StoredTemplate & { parts: Part[] },
  {
    ids,
    place,
    seenFrom,
    isThere,
  }: {
    ids: Map<string, string>;
    place: PagePlace | { kind: "base"; id: string };
    seenFrom: string;
    isThere: boolean;
  },
): Promise<
  { status: "renewed"; parts: Part[]; copies: UsedCopies } | FilesRefusal
> {
  const mine = new Set(files.map(({ id }) => id));
  const targets = parts
    .flatMap(targetsOf)
    .filter((it) => !ids.has(keyOf(it)) && !mine.has(it.id));
  const { seen, sources } = await withActingAccount(actor, (client) =>
    selectOutside(client, seenFrom, targets, {
      except: isThere ? place.id : null,
    }),
  );
  const copied = await copyAll(actor, isThere ? place.id : { workspaceId }, [
    { sources: files, of: "template" },
    { sources },
  ]);
  if (copied.status !== "copied") return copied;
  const [own = [], outside = []] = copied.copies;
  for (const { source, id } of copied.copies.flat()) {
    ids.set(keyOf({ kind: "file", id: source }), id);
  }
  const { publicUrl } = readAuthEnv();
  const relinking = {
    target: (it: Target) =>
      ids.get(keyOf(it)) ?? (seen.has(keyOf(it)) ? it.id : null),
    address: relinkAddress(publicUrl, workspaceId, place, (it) =>
      ids.get(keyOf(it)),
    ),
  };
  return {
    status: "renewed",
    parts: parts.map((part) => ({
      ...relinkPart(part, relinking),
      id: ids.get(keyOf(part))!,
      parentId:
        part.parentId &&
        ids.get(keyOf({ kind: parentKindOf(part.kind), id: part.parentId }))!,
    })),
    copies: { own, outside },
  };
}

/** Converts the contents of pages and boards. What they name in `made` is there only once they are stored. */
export async function makeParts(
  actor: Actor,
  parts: Part[],
  madeIds: ReadonlySet<string>,
  onto: { pageId: string; revision: number } | null,
): Promise<
  | ({ status: "made" } & Pick<PreparedUse, "onto" | "pages" | "boards">)
  | UseRefusal
> {
  const result: Pick<PreparedUse, "onto" | "pages" | "boards"> = {
    ...{ onto: null, pages: [], boards: [] },
  };
  for (const part of parts) {
    const { id, parentId, title, symbol } = part;
    if (part.kind === "board") {
      const board = BoardDocument.create(part.elements);
      result.boards.push({ id, title, look: part.look, symbol, board });
      continue;
    }
    if (part.kind !== "page") continue;
    const { labels, fields } = part;
    const json = toJson(part.page);
    const newTargets = targetsOf(part).filter((it) => !madeIds.has(it.id));
    const page = { id, title, labels, fields, symbol };
    if (id === onto?.pageId) {
      const { revision } = onto;
      const input = { revision, json, newTargets };
      const prepared = await prepareBlocks(actor, id, input);
      if (prepared.status !== "prepared") return refusedContent(prepared);
      result.onto = { ...page, change: prepared.prepared };
      continue;
    }
    const prepared = await prepareNewBlocks({ json, newTargets });
    if (prepared.status !== "prepared") return { status: "unreadable" };
    result.pages.push({ ...page, parentId, content: prepared.content });
  }
  return { status: "made", ...result };
}

function refusedContent({
  status,
}: Exclude<
  Awaited<ReturnType<typeof prepareBlocks>>,
  { status: "prepared" }
>): UseRefusal {
  switch (status) {
    case "not_found":
    case "forbidden":
    case "restricted":
    case "locked":
      return { status };
    // Somebody has begun to write meanwhile.
    case "revision_expired":
      return { status: "not_empty" };
    default:
      return { status: "unreadable" };
  }
}

export type CreatedFromTemplate = {
  status: "created";
  kind: TemplateKind;
  /** The topmost page or the board. */
  id: string;
  /** All pages that have the content of the template now, the topmost one included. */
  pages: number;
  files: number;
};

/** Throws a ConversionError when something has changed since it was prepared. */
export function createFromTemplate(
  actor: Actor,
  prepared: PreparedUse,
): Promise<CreatedFromTemplate | UseRefusal> {
  const { workspaceId, place, parentId, onto, copies } = prepared;
  return withSharedTransaction(actor, async (client) => {
    if (prepared.kind === "page") {
      await client.query("SELECT app.lock_page_tree($1)", [workspaceId]);
    }
    // The rights may have ended meanwhile.
    const above = onto?.id ?? parentId;
    if (onto) {
      const access = await checkOnto(client, onto.id);
      if (access.status !== "ok") return access;
      if (access.placeId !== place.id)
        throw new ConversionError("conversion_busy");
    }
    const refused = await checkPlace(client, workspaceId, place, above);
    if (refused) return refused;
    await lockPlaces(client, [place.id]);
    const { rows } = await client.query<{
      open: boolean;
      version: number | null;
    }>(
      "SELECT app.place_is_open($1) AS open, app.hold_template($2) AS version",
      [place.id, prepared.template.id],
    );
    const { open, version } = rows[0]!;
    if (!open) return { status: "archived" as const };
    if (version === null) return { status: "not_found" as const };
    if (version !== prepared.template.version) {
      throw new ConversionError("conversion_busy");
    }
    await releaseUsed(client, copies, place.id);
    await placeParts(client, actor, prepared);
    await recordCopies(
      client,
      copiesOf(prepared).map(({ id }) => id),
    );
    return {
      status: "created" as const,
      kind: prepared.kind,
      id: (onto ?? prepared.pages[0] ?? prepared.boards[0])!.id,
      pages: prepared.pages.length + (onto ? 1 : 0),
      files: copiesOf(prepared).length,
    };
  });
}

/** Makes the copies files of the place. Throws a ConversionError when a file has changed since it was copied. */
export async function releaseUsed(
  client: PoolClient,
  { own, outside }: UsedCopies,
  placeId: string,
): Promise<void> {
  if (
    !(await withTemplateFiles(client, () => areCurrent(client, own))) ||
    !(await areCurrent(client, outside))
  ) {
    throw new ConversionError("conversion_busy");
  }
  await releaseTemplateCopies(client, own, { placeId });
  await releaseCopies(client, outside, placeId);
}

/** The values of those fields that still have the type for which they were stored. */
async function valuesOf(
  client: PoolClient,
  { fields }: Pick<NewPage, "fields">,
): Promise<FieldValues> {
  if (fields.length === 0) return {};
  const { rows } = await client.query<{ id: string; type: string }>(
    "SELECT id, type FROM field_definition WHERE id = ANY ($1::uuid[])",
    [fields.map(({ id }) => id)],
  );
  const types = new Map(rows.map(({ id, type }) => [id, type]));
  return Object.fromEntries(
    fields
      .filter(({ id, type }) => types.get(id) === type)
      .map(({ id, value }) => [id, value]),
  );
}

/**
 * Creates the pages and boards inside the transaction of the actor, which holds the tree and the place. The files that
 * they show are there already. Whatever goes wrong ends the transaction.
 */
export async function placeParts(
  client: PoolClient,
  actor: Actor,
  {
    workspaceId,
    place,
    onto,
    pages,
    boards,
  }: Pick<PreparedUse, "workspaceId" | "place" | "onto" | "pages" | "boards">,
): Promise<void> {
  const active = await selectActive(client, "labels", workspaceId, [
    ...new Set([...(onto?.labels ?? []), ...pages.flatMap((it) => it.labels)]),
  ]);
  if (onto) await fillPage(client, actor, workspaceId, place, onto, active);
  for (const {
    id,
    parentId,
    title,
    labels,
    symbol,
    content,
    fields,
  } of pages) {
    const created = await createPage(actor, place, {
      ...{ id, parentId, title, content },
      labels: labels.filter((label) => active.has(label)),
      copiedFields: await valuesOf(client, { fields }),
    });
    // It points to something that has gone since.
    if (created.status === "unknown_target") {
      throw new ConversionError("conversion_busy");
    }
    if (created.status !== "created") {
      throw new Error(`A page was not made: ${created.status}`);
    }
    if (symbol) {
      const image = symbol.image?.content ?? null;
      await addSymbol(actor, { kind: "page", id }, symbol, image);
    }
  }
  const at = { workspaceId, placeId: place.id.toLowerCase() };
  for (const { title, ...board } of boards) {
    await placeBoard(client, actor, at, { ...board, name: title });
  }
}

/** Lets an empty page begin with the topmost one. What the page has already stays, and only a missing title comes. */
async function fillPage(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  place: PagePlace,
  {
    id,
    title,
    labels,
    fields,
    symbol,
    change,
  }: NonNullable<PreparedUse["onto"]>,
  active: ReadonlySet<string>,
): Promise<void> {
  // Stronger than what storePrepared takes, because the title changes: taking it later could end in a deadlock.
  await client.query("SELECT 1 FROM page WHERE id = $1 FOR UPDATE", [id]);
  const { revision } = await lockHead(client, id);
  // Somebody has begun to write meanwhile.
  if (revision !== change.base) throw new ConversionError("conversion_busy");
  const before = await selectTitle(client, id);
  const added = labels.filter(
    (label) => active.has(label) && !before.labels.includes(label),
  );
  const values = await bringPageValues(
    client,
    { workspaceId, placeId: place.id, pageId: id },
    { ...(await valuesOf(client, { fields })), ...before.customFields },
    before.customFields,
  );
  const isUntitled = before.title === UNTITLED_PAGE;
  if (isUntitled || added.length > 0 || values.length > 0) {
    const isAgent = actor.tokenId !== undefined;
    if (isAgent) await saveVersion(client, id, null, "before_agent");
    await updateTitle(
      client,
      actor,
      { id, workspaceId },
      {
        title: isUntitled ? title : before.title,
        content: before.content,
        labels: added.length > 0 ? [...before.labels, ...added] : undefined,
        values,
      },
    );
  }
  const stored = await withoutMentions(client, () =>
    storePrepared(client, actor, id, change),
  );
  if (stored.status !== "stored") throw new ConversionError("conversion_busy");
  if (symbol && !(await getSymbolForExport(actor, id))) {
    const image = symbol.image?.content ?? null;
    await addSymbol(actor, { kind: "page", id }, symbol, image);
  }
  await finish(client, workspaceId, place.id, id);
}
