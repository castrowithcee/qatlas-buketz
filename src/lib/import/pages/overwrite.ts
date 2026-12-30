import type { PoolClient } from "pg";
import { areActive } from "@/lib/catalogs";
import { lockVersion } from "@/lib/db/version";
import { checkPageValues, type FieldValues } from "@/lib/fields";
import {
  changePage,
  checkWritable,
  isActiveType,
  lockHead,
  lockTreeOf,
  movePage,
  saveVersion,
  type PageState,
} from "@/lib/pages";
import { clientHasPlacePermission } from "@/lib/permissions";
import type { PreviewOutcome } from "../rules";
import { selectCurrent } from "./comparison";
import {
  parentOf,
  problem,
  updatePageOrigin,
  type Done,
  type Item,
  type PageOrigin,
  type Run,
} from "./execute";
import type { ImportPlace } from "./job";
import type { PageProblem } from "./rules";

/**
 * Overwriting pages and files of an earlier import. Whoever manages the place chooses them when the
 * execution starts. They get exactly the differences that the preview showed, and only while nobody
 * has changed them since then.
 */

/** All that differ, or the numbers of those to overwrite. */
export type PageOverwrite = "different" | number[];

export type InvalidPageChoice = {
  status: "invalid_choice";
  /** Index in the list. */
  index: number;
  reason: "unknown" | "not_different";
};

/** Whether the actor may overwrite, asked in every transaction that does it. */
export const mayOverwrite = (
  client: PoolClient,
  { kind, placeId }: Pick<ImportPlace, "kind" | "placeId">,
) => clientHasPlacePermission(client, kind, placeId, "project.manage");

/** Keeps what to overwrite, once the import is locked. Null when that is done. */
export async function choosePages(
  client: PoolClient,
  importId: string,
  overwrite: PageOverwrite,
): Promise<InvalidPageChoice | null> {
  if (overwrite !== "different") {
    const { rows } = await client.query<{
      number: number;
      outcome: PreviewOutcome;
    }>(
      `SELECT t.number, t.outcome FROM page_import_item t JOIN page_import i ON i.id = t.import_id
        WHERE i.id = $1 AND (t.kind <> 'original' OR i.keep_originals)`,
      [importId],
    );
    const outcomes = new Map(rows.map((row) => [row.number, row.outcome]));
    const index = overwrite.findIndex((n) => outcomes.get(n) !== "different");
    if (index !== -1) {
      const reason = outcomes.has(overwrite[index]!)
        ? "not_different"
        : "unknown";
      return { status: "invalid_choice", index, reason };
    }
  }
  await client.query(
    `UPDATE page_import_item SET overwrite = true
      WHERE import_id = $1 AND outcome = 'different'
        AND ($2::integer[] IS NULL OR number = ANY ($2))`,
    [importId, overwrite === "different" ? null : overwrite],
  );
  return null;
}

/**
 * Gives the page title, labels, values of fields and place of the source. Its content follows with that of the others.
 * What was there stays as a version, whoever wrote it. state is the content as it was read before
 * the transaction, null when that failed.
 */
export async function overwritePage(
  run: Run,
  item: Item,
  origin: PageOrigin,
  state: PageState | null,
): Promise<Done> {
  const { client, actor, place } = run;
  const { objectId } = origin;
  const keep = (code: PageProblem["code"]): Done => ({
    number: item.number,
    step: "done",
    executed: "unchanged",
    problems: [problem(code)],
  });
  // Moving takes the lock of the tree, which comes before any lock of a page.
  await lockTreeOf(client, objectId);
  if (await lockVersion(client, "page", objectId, item.version!)) {
    return keep("conflict");
  }
  const { status } = await checkWritable(client, objectId);
  if (status === "restricted") return keep(status);
  // Moving is open to a locked page.
  if (
    status === "locked" &&
    item.changes.some(({ field }) => field !== "parent")
  ) {
    return keep(status);
  }
  const { revision } = await lockHead(client, objectId);
  const before = (await selectCurrent(client, [objectId])).get(objectId)!;
  if (
    objectId !== item.objectId ||
    revision !== item.revision ||
    // Another place in the tree does not count for the version.
    before.parentId !== item.seenParentId
  ) {
    return keep("conflict");
  }
  if (state?.revision !== revision) return keep("content_error");
  await saveVersion(client, objectId, state, "automatic");

  const isChanged = (field: string) =>
    item.changes.some((change) => change.field === field);
  const problems: PageProblem[] = [];
  let labels = isChanged("labels") ? item.labels! : undefined;
  // What the page has already it may keep, also when it is not active any more.
  const added = labels?.filter((id) => !before.labels.includes(id)) ?? [];
  if (!(await areActive(client, "labels", place.workspaceId, added))) {
    problems.push(problem("invalid_type", "labels"));
    labels = undefined;
  }
  // Only in a preview from before pages had labels.
  let type = isChanged("type") ? item.type : undefined;
  if (type && !(await isActiveType(client, place.workspaceId, type))) {
    problems.push(problem("invalid_type", "type"));
    type = undefined;
  }
  const customFields: FieldValues = {};
  if (isChanged("customFields")) {
    const at = { ...place, pageId: objectId };
    // One by one, so that one that cannot be chosen any more does not keep out the others.
    for (const entry of Object.entries(item.customFields ?? {})) {
      const values = Object.fromEntries([entry]);
      const checked = await checkPageValues(
        client,
        at,
        values,
        before.customFields,
      );
      if (checked.status === "ok") Object.assign(customFields, values);
      else if (!problems.some(({ field }) => field === "customFields")) {
        problems.push(problem("invalid_value", "customFields"));
      }
    }
  }
  let { version } = before;
  if (
    labels ||
    type !== undefined ||
    isChanged("title") ||
    Object.keys(customFields).length > 0
  ) {
    const title = isChanged("title") ? item.title : undefined;
    const changed = await changePage(actor, objectId, {
      version,
      title,
      labels,
      type,
      customFields,
    });
    if (changed.status === "changed") version = changed.page.version;
    else problems.push(problem("invalid_title", "title"));
  }
  if (isChanged("parent")) {
    const parent = await parentOf(run, item);
    if ("problem" in parent) {
      problems.push(problem(parent.problem, "parent"));
    } else {
      const { status } = await movePage(actor, objectId, {
        version,
        parentId: parent.id,
      });
      if (status !== "moved") {
        const isKnown = status === "cycle" || status === "restricted";
        problems.push(problem(isKnown ? status : "parent_missing", "parent"));
      }
    }
  }
  // What was refused stays a difference to what the last import wrote.
  const failed = (field: string) => problems.some((p) => p.field === field);
  const now = (await selectCurrent(client, [objectId])).get(objectId)!;
  await updatePageOrigin(run, item.path, {
    title: failed("title") ? origin.title : now.title,
    labels: failed("labels") || failed("type") ? origin.labels : now.labels,
    customFields: failed("customFields")
      ? origin.customFields
      : now.customFields,
    parentId: failed("parent") ? origin.parentId : now.parentId,
  });
  return {
    number: item.number,
    step: isChanged("content") ? "content" : "done",
    executed: "overwritten",
    version,
    revision,
    problems,
  };
}
