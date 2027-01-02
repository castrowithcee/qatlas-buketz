import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { duplicateBoard, prepareDuplicate } from "@/lib/boards";
import { BoardStateError } from "@/lib/boards/format";
import { selectActive } from "@/lib/catalogs";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import {
  beginUpload,
  discardContents,
  getDownload,
  getFile,
  receiveUpload,
  releaseUpload,
  type PendingUpload,
  type ReceivedContent,
} from "@/lib/files";
import { errorFields, log } from "@/lib/log";
import { withoutMentions } from "@/lib/notifications/text-mentions";
import {
  COPY_MAX_BYTES,
  COPY_MAX_FILES,
  createPage,
  getPage,
  prepareNewBlocks,
} from "@/lib/pages";
import { ConversionError, openPage, type Target } from "@/lib/pages/collab";
import { keyOf } from "@/lib/pages/collab/targets";
import { selectRevision } from "@/lib/pages/content-sql";
import { selectTitles } from "@/lib/pages/content-titles";
import type { Page } from "@/lib/pages/format/types";
import {
  clientHasPlacePermission,
  type TeamPlaceKind,
} from "@/lib/permissions";
import { checkTarget, lockPlaces } from "@/lib/places/target";
import type { ByteRange } from "@/lib/storage";
import { createTask, getTask, listComments } from "@/lib/tasks";
import {
  recordInspectionCopy,
  withInspection,
  type InspectedObject,
} from "./access";
import {
  boardFiles,
  boardForCopy,
  boardTargets,
  descriptionForCopy,
  descriptionTargets,
  pageForCopy,
  pageTargets,
  type CopyContext,
  type CopyOmission,
} from "./copy-content";
import { selectAreasOf, selectOwnInspection } from "./objects";

export type { CopyOmission } from "./copy-content";

/**
 * Copies from an inspected area into a place of the team. What is copied is read with an entry of its
 * own in the log, each file that comes along too. Everything is prepared in front of the transaction
 * that writes: it notes the copies and creates them, or does neither. In the area nothing changes.
 *
 * The copy is new work of the actor. Its earlier versions, its history and who worked on it stay where
 * they are, and it points to nothing in a personal area. Files are uploaded anew, so others see them
 * after the virus scan.
 */

export type CopyTarget = { kind: Exclude<TeamPlaceKind, "base">; id: string };

type RefusalStatus =
  /** The inspection is over, or the area has no such object. */
  | "not_open"
  | "place_not_found"
  /** Also for a personal area and the projects in it. */
  | "place_forbidden"
  | "place_archived"
  /** More files or bytes than one copy takes, or a content beyond the limits of today. */
  | "too_large"
  /** What is stored cannot be read. */
  | "unreadable"
  | "storage_failed"
  /** There is no time for it just now, or something it points to went away meanwhile. */
  | "try_again";

export type CopyInspectedResult =
  | {
      status: "copied";
      /** Of the page, board, file or task in the team. */
      id: string;
      omitted: CopyOmission[];
    }
  | { status: RefusalStatus };

/** Ends the copy, and the transaction with everything in it. */
export class Refused extends Error {
  constructor(readonly status: RefusalStatus) {
    super(status);
    this.name = "Refused";
  }
}

type Source = {
  entryId: string;
  id: string;
  name: string;
  size: number;
  open: (range?: ByteRange) => Promise<AsyncIterable<Uint8Array>>;
};
type StoredFile = {
  entryId: string;
  /** Of the copy. */
  id: string;
  upload: PendingUpload;
  content: ReceivedContent;
};

/** One copy into a place of the team, for the operations here and in copy-table.ts. */
export class Copying {
  private readonly keys: string[] = [];

  constructor(
    private readonly actor: Actor,
    private readonly inspectionId: string,
    private readonly target: { kind: TeamPlaceKind; id: string },
  ) {}

  async run(
    work: (copying: Copying) => Promise<CopyInspectedResult>,
  ): Promise<CopyInspectedResult> {
    let isDone = false;
    try {
      await this.checkPlace();
      const result = await work(this);
      isDone = true;
      return result;
    } catch (error) {
      if (error instanceof Refused) return { status: error.status };
      if (error instanceof ConversionError) return { status: "try_again" };
      if (error instanceof BoardStateError) return { status: "unreadable" };
      throw error;
    } finally {
      if (!isDone) await this.discard();
    }
  }

  private checkPlace(): Promise<void> {
    const { actor, inspectionId, target } = this;
    return withActingAccount(actor, async (client) => {
      const found = await selectOwnInspection(client, inspectionId);
      if (!found) throw new Refused("not_open");
      const place = await checkTarget(client, found.workspaceId, target, []);
      if (place.status !== "ok") throw new Refused(refusalOf(place.status));
      const { rows } = await client.query<{ isPrivate: boolean }>(
        `SELECT kind = 'personal' OR area_id IS NOT NULL AS "isPrivate" FROM place WHERE id = $1`,
        [target.id],
      );
      if (
        rows[0]!.isPrivate ||
        // A base gets a table, which takes more than the right to edit.
        (target.kind === "base" &&
          !(await clientHasPlacePermission(
            client,
            "base",
            target.id,
            "project.manage",
          )))
      ) {
        throw new Refused("place_forbidden");
      }
      if (place.archived) throw new Refused("place_archived");
    });
  }

  /** Reads one object with its entry in the log. */
  async read<T>(
    object: InspectedObject,
    fn: (client: PoolClient) => Promise<T | null>,
  ): Promise<{ entryId: string; value: T }> {
    const { actor, inspectionId } = this;
    const result = await withInspection(actor, inspectionId, object, fn);
    if (result.status !== "open" || result.value === null) {
      throw new Refused("not_open");
    }
    return { entryId: result.entryId, value: result.value };
  }

  /** Those of the files that lie in the area and that everybody there may see. */
  async readFiles(ids: string[]): Promise<Source[]> {
    if (ids.length > COPY_MAX_FILES) throw new Refused("too_large");
    const { actor, inspectionId } = this;
    const found: Source[] = [];
    for (const id of ids) {
      const object = { kind: "file" as const, id };
      const result = await withInspection(
        actor,
        inspectionId,
        object,
        async () => {
          const file = await getFile(actor, id, ["scanStatus"]);
          const isReleased =
            file?.scanStatus === "clean" || file?.scanStatus === "unscanned";
          return isReleased ? getDownload(actor, id) : null;
        },
      );
      if (result.status === "open" && result.value?.status === "ok") {
        const { name, size, open } = result.value.file;
        found.push({ entryId: result.entryId, id, name, size, open });
      }
    }
    if (found.reduce((sum, { size }) => sum + size, 0) > COPY_MAX_BYTES) {
      throw new Refused("too_large");
    }
    return found;
  }

  /** Uploads the contents for the place, `ids` names their copies. */
  async store(
    sources: Source[],
    ids: ReadonlyMap<string, string>,
  ): Promise<StoredFile[]> {
    const { kind, id: placeId } = this.target;
    const stored: StoredFile[] = [];
    for (const { entryId, id, name, size, open } of sources) {
      const begun = await beginUpload(
        this.actor,
        kind === "project"
          ? { projectId: placeId, name }
          : kind === "base"
            ? { baseId: placeId, name }
            : { teamspaceId: placeId, name },
        size,
      );
      if (begun.status !== "begun") throw new Refused(refusalOf(begun.status));
      const { upload } = begun;
      this.keys.push(upload.storageKey);
      let content;
      try {
        content = await receiveUpload(upload, await open());
      } catch (error) {
        log("error", "file of an area not copied", errorFields(error));
        throw new Refused("storage_failed");
      }
      if (!content) throw new Refused("too_large");
      stored.push({ entryId, id: ids.get(id)!, upload, content });
    }
    return stored;
  }

  /** What the actor sees of the targets by its own rights and that lies in no personal area. */
  async keeps(targets: Target[]): Promise<CopyContext["keeps"]> {
    const { actor, target } = this;
    const kept = await withActingAccount(actor, async (client) => {
      const areas = await selectAreasOf(client, targets);
      const titles = await selectTitles(client, target.id, targets);
      return titles.filter(
        ({ id, title }) => title !== null && !areas.has(id.toLowerCase()),
      );
    });
    const known = new Set(kept.map(keyOf));
    return (it) => known.has(keyOf(it));
  }

  /** Notes that the objects of the entries were copied and lets create add them, all or nothing. */
  write(
    entryId: string,
    files: StoredFile[],
    create: (client: PoolClient) => Promise<string>,
  ): Promise<string> {
    const { actor, inspectionId, target } = this;
    return withSharedTransaction(actor, async (client) => {
      const found = await selectOwnInspection(client, inspectionId);
      if (!found) throw new Refused("not_open");
      // From the outside in, as whoever moves pages with their files. A base has none.
      if (target.kind !== "base") {
        await client.query("SELECT app.lock_page_tree($1)", [
          found.workspaceId,
        ]);
      }
      await lockPlaces(client, [target.id]);
      const entries = new Set([
        entryId,
        ...files.map(({ entryId }) => entryId),
      ]);
      for (const entry of entries) {
        if (!(await recordInspectionCopy(client, entry, target.id))) {
          throw new Refused("not_open");
        }
      }
      for (const { upload, content, id } of files) {
        const released = await releaseUpload(
          actor,
          { ...upload, newFileId: id },
          content,
        );
        if (released.status !== "released") {
          throw new Refused(refusalOf(released.status));
        }
      }
      return create(client);
    });
  }

  /** Never throws: what stays is removed by the cleanup of uploads. */
  private async discard(): Promise<void> {
    if (this.keys.length === 0) return;
    try {
      await discardContents(this.actor, this.keys);
    } catch (error) {
      log("warn", "copied files left to the cleanup", errorFields(error));
    }
  }
}

/** What an operation answers that did pass checkPlace before. */
export function refusalOf(status: string): RefusalStatus {
  switch (status) {
    case "not_found":
    case "place_not_found":
      return "place_not_found";
    case "forbidden":
    case "place_forbidden":
      return "place_forbidden";
    case "archived":
      return "place_archived";
    default:
      return "try_again";
  }
}

const copyIds = (files: Source[]) =>
  new Map(files.map(({ id }) => [id, randomUUID()]));

/** One page at the top of the place. Its subpages stay out, each is opened and copied by itself. */
export function copyInspectedPage(
  actor: Actor,
  inspectionId: string,
  pageId: string,
  target: CopyTarget,
): Promise<CopyInspectedResult> {
  return new Copying(actor, inspectionId, target).run(async (copying) => {
    const object = { kind: "page" as const, id: pageId };
    const { entryId, value } = await copying.read(object, async (client) => {
      const stored = await selectRevision(client, pageId);
      const fields = [
        "title",
        "labels",
        "customFields",
        "hasChildren",
        "symbol",
      ] as const;
      const page = await getPage(actor, pageId, fields);
      const found = await selectOwnInspection(client, inspectionId);
      if (!stored || !page || !found) return null;
      const named = page.labels!;
      // Inactive ones are not for a new page.
      const active = await selectActive(
        client,
        "labels",
        found.workspaceId,
        named,
      );
      const labels = named.filter((id) => active.has(id));
      return { stored, page, labels };
    });
    const { title, hasChildren, ...rest } = value.page;
    const { source } = value.stored;
    const opened = source && (await openPage(source));
    if (!opened?.ok) throw new Refused("unreadable");
    const page = JSON.parse(new TextDecoder().decode(opened.page)) as Page;

    const targets = pageTargets(page);
    const shown = targets.flatMap(({ kind, id }) =>
      kind === "file" ? id.toLowerCase() : [],
    );
    const sources = await copying.readFiles([...new Set(shown)]);
    const files = copyIds(sources);
    const { json, newTargets, omitted } = pageForCopy(page, {
      instance: readAuthEnv().publicUrl,
      files,
      keeps: await copying.keeps(targets),
    });
    const prepared = await prepareNewBlocks({ json, newTargets });
    if (prepared.status !== "prepared") {
      const { code } = prepared.error;
      throw new Refused(code === "page_too_large" ? "too_large" : "unreadable");
    }
    const { content } = prepared;
    const stored = await copying.store(sources, files);
    const id = await copying.write(entryId, stored, async () => {
      const created = await createPage(actor, target, {
        title: title!,
        labels: value.labels,
        copiedFields: value.page.customFields,
        content,
      });
      if (created.status === "created") return created.page.id;
      throw new Refused(refusalOf(created.status));
    });
    if (hasChildren) omitted.push("subpages");
    if ("symbol" in rest && rest.symbol) omitted.push("symbol");
    return { status: "copied", id, omitted };
  });
}

export function copyInspectedBoard(
  actor: Actor,
  inspectionId: string,
  boardId: string,
  target: CopyTarget,
): Promise<CopyInspectedResult> {
  return new Copying(actor, inspectionId, target).run(async (copying) => {
    const { entryId, value: prepared } = await copying.read(
      { kind: "board", id: boardId },
      () => prepareDuplicate(actor, boardId, {}),
    );
    if (prepared.status !== "prepared") throw new Refused("unreadable");
    const sources = await copying.readFiles(boardFiles(prepared.board));
    const files = copyIds(sources);
    const instance = readAuthEnv().publicUrl;
    const keeps = await copying.keeps(boardTargets(prepared.board, instance));
    const { board, omitted } = boardForCopy(prepared.board, {
      instance,
      files,
      keeps,
    });
    const stored = await copying.store(sources, files);
    const id = await copying.write(entryId, stored, async () => {
      const copy = await duplicateBoard(actor, {
        ...prepared,
        ...{ target, board, symbol: null },
      });
      if (copy.status === "created") return copy.board.id;
      throw new Refused(refusalOf(copy.status));
    });
    if (prepared.symbol) omitted.push("symbol");
    return { status: "copied", id, omitted };
  });
}

export function copyInspectedFile(
  actor: Actor,
  inspectionId: string,
  fileId: string,
  target: CopyTarget,
): Promise<CopyInspectedResult> {
  return new Copying(actor, inspectionId, target).run(async (copying) => {
    const sources = await copying.readFiles([fileId]);
    if (!sources[0]) throw new Refused("not_open");
    const files = copyIds(sources);
    const stored = await copying.store(sources, files);
    const { entryId } = sources[0];
    const copy = files.get(fileId)!;
    const id = await copying.write(entryId, stored, async () => copy);
    return { status: "copied", id, omitted: [] };
  });
}

/** Title, description, priority and dates. The copy gets the first open status of its new project. */
export function copyInspectedTask(
  actor: Actor,
  inspectionId: string,
  taskId: string,
  projectId: string,
): Promise<CopyInspectedResult> {
  const target = { kind: "project" as const, id: projectId };
  return new Copying(actor, inspectionId, target).run(async (copying) => {
    const { entryId, value } = await copying.read(
      { kind: "task", id: taskId },
      async () => {
        const task = await getTask(actor, taskId);
        const comments = await listComments(actor, taskId, {
          descending: false,
          limit: 1,
          after: null,
        });
        return (
          task && {
            task: task as Required<typeof task>,
            hasComments: comments.status === "ok" && comments.items.length > 0,
          }
        );
      },
    );
    const { task, hasComments } = value;
    const instance = readAuthEnv().publicUrl;
    const targets = descriptionTargets(task.description, instance);
    const { description, omitted } = descriptionForCopy(task.description, {
      instance,
      keeps: await copying.keeps(targets),
    });
    const { title, priority, planned, deadline } = task;
    const id = await copying.write(entryId, [], (client) =>
      withoutMentions(client, async () => {
        const created = await createTask(actor, projectId, {
          ...{ title, description, priority, planned, deadline },
        });
        if (created.status === "created") return created.task.id;
        throw new Refused(refusalOf(created.status));
      }),
    );
    const { parent, subtasks, blockedBy, blocks } = task;
    const had: [CopyOmission, boolean][] = [
      ["comments", hasComments],
      ["attachments", task.attachments.length > 0],
      [
        "fields",
        Object.values(task.customFields).some((value) => value !== null),
      ],
      ["labels", task.labels.length > 0],
      ["type", task.type !== null],
      ["assignee", task.assignee !== null],
      ["agent", task.agent !== null],
      ["milestone", task.milestone],
      [
        "relations",
        parent !== null ||
          [subtasks, blockedBy, blocks].some(({ length }) => length > 0),
      ],
    ];
    omitted.push(...had.flatMap(([name, has]) => (has ? [name] : [])));
    return { status: "copied", id, omitted };
  });
}
