import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { changeAutomation, createAutomation } from "@/lib/automations";
import { markBaseExamples } from "@/lib/bases";
import { normalizeBaseName } from "@/lib/bases/rules";
import { LISTED_CATALOGS, lockCatalog } from "@/lib/catalogs";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import { bindField } from "@/lib/fields";
import type { FieldType } from "@/lib/fields/value";
import { createFileFolder, discardCopies, recordCopies } from "@/lib/files";
import { saveInstructions } from "@/lib/instructions";
import { ConversionError } from "@/lib/pages/collab";
import { clientHasWorkspacePermission } from "@/lib/permissions";
import { changeProject, createProject } from "@/lib/projects";
import { normalizeProjectName } from "@/lib/projects/name";
import { addSymbol } from "@/lib/symbols";
import { connectTasks, insertTasks, type NewTask } from "@/lib/tasks/bulk";
import { holdLists } from "@/lib/tasks/lists";
import { createSection } from "@/lib/tasks/sections";
import { createTeamspace } from "@/lib/teamspaces";
import { normalizeTeamspaceName } from "@/lib/teamspaces/rules";
import { insertSharedViews } from "@/lib/views/bulk";
import { muteWebhooks } from "@/lib/webhooks";
import type { FilesRefusal } from "./files";
import { findBuiltIn } from "./built-in/lookup";
import {
  entriesWithIds,
  fieldsWithIds,
  matchCatalogs,
  valueWithIds,
} from "./match";
import { giveLists } from "./lists";
import { keyOf } from "./outside";
import type {
  AppPart,
  BasePart,
  EntriesPart,
  PlacePart,
  TaskPart,
} from "./parts";
import { holdTemplate, selectStored } from "./read";
import {
  isPlaceTemplate,
  type Omitted,
  type PlaceTemplateKind,
  type TemplateKind,
} from "./rules";
import { idsIn, isMember, selectAnyPlace, UUID } from "./shared";
import {
  copiesOf,
  makeParts,
  placeParts,
  releaseUsed,
  renewParts,
  type NewBoard,
  type NewPage,
  type UsedCopies,
} from "./use";
import { createBaseOf } from "./use-base";
import { ruleName, ruleWithIds, viewWithIds } from "./views-and-rules";

/**
 * Making a new project, teamspace or base of a template. It appears once it is finished, in one transaction, and belongs to
 * whoever makes it like an empty one. All tasks begin in the first open status. Nobody is told of anything in it, no
 * rule runs and no webhook is called, while the changes and the search get to know all of it. Reading, converting and
 * copying comes in front of the transaction.
 */

export type PlaceUseRefusal =
  | {
      status:
        | "not_found"
        | "forbidden"
        | "invalid_name"
        /** The template is one of pages or of a board, or only one of a base can go into a personal area. */
        | "wrong_kind"
        | "unreadable";
    }
  | FilesRefusal;

type Prepared = {
  status: "prepared";
  workspaceId: string;
  template: { id: string; version: number };
  name: string;
  copies: UsedCopies;
};
type PreparedContent = Prepared & {
  kind: PlacePart["kind"];
  /** Has the id of the new one. */
  place: PlacePart;
  tasks: TaskPart[];
  pages: NewPage[];
  boards: NewBoard[];
};
type PreparedBase = Prepared &
  PlaceChoice & {
    kind: "base";
    /** Has the id of the new one. */
    base: BasePart;
    apps: AppPart[];
    entries: EntriesPart[];
  };
export type PreparedPlace = PreparedContent | PreparedBase;

export type PlaceChoice = {
  /** Of a base alone: whether it goes into the personal area of the actor, and not to the team. */
  personal: boolean;
};
const FOR_THE_TEAM: PlaceChoice = { personal: false };

export type CreatedPlace = {
  status: "created";
  kind: PlaceTemplateKind;
  id: string;
  tasks: number;
  pages: number;
  files: number;
  /** Only of a base. */
  entries: number;
  /** What the workspace has no more and the actor may not make, and what of the project depends on it. */
  omitted: Omitted[];
};

const PERMISSIONS = {
  project: "projects.create",
  teamspace: "teamspaces.create",
  base: "bases.create",
} as const;

const NORMALIZE = {
  project: normalizeProjectName,
  teamspace: normalizeTeamspaceName,
  base: normalizeBaseName,
};
export const normalizePlaceName = (kind: PlaceTemplateKind, name: string) =>
  NORMALIZE[kind](name);

/** Whether the actor may make a place of the template, and its kind. */
export async function checkPlaceUse(
  client: PoolClient,
  templateId: string,
  { personal } = FOR_THE_TEAM,
): Promise<
  | { status: "ok"; kind: PlaceTemplateKind; workspaceId: string }
  | { status: "not_found" | "forbidden" | "wrong_kind" }
> {
  if (!UUID.test(templateId)) return { status: "not_found" };
  const { rows } = await client.query<{
    kind: TemplateKind;
    workspaceId: string;
  }>(`SELECT kind, workspace_id AS "workspaceId" FROM template WHERE id = $1`, [
    templateId,
  ]);
  const builtIn = rows[0] ? null : await findBuiltIn(client, templateId);
  const found =
    rows[0] ?? (builtIn && { ...builtIn, kind: builtIn.template.kind });
  if (!found) return { status: "not_found" };
  const { kind, workspaceId } = found;
  if (!isPlaceTemplate(kind) || (personal && kind !== "base")) {
    return { status: "wrong_kind" };
  }
  const may =
    (await isMember(client, workspaceId)) &&
    (personal
      ? await mayHaveOwn(client, workspaceId, kind)
      : await clientHasWorkspacePermission(
          client,
          workspaceId,
          PERMISSIONS[kind],
        ));
  return may ? { status: "ok", kind, workspaceId } : { status: "forbidden" };
}

async function mayHaveOwn(
  client: PoolClient,
  workspaceId: string,
  kind: PlaceTemplateKind,
): Promise<boolean> {
  const { rows } = await client.query<{ may: boolean }>(
    "SELECT app.may_create_own($1, $2) AS may",
    [workspaceId, kind],
  );
  return rows[0]!.may;
}

/**
 * Everything that createPlace needs. Whoever calls it passes copiesOf on to discardCopies in the end. Throws a
 * ConversionError when there is no time to convert the pages.
 */
export async function preparePlace(
  actor: Actor,
  templateId: string,
  rawName: string,
  { personal } = FOR_THE_TEAM,
): Promise<PreparedPlace | PlaceUseRefusal> {
  const found = await withActingAccount(actor, async (client) => {
    const may = await checkPlaceUse(client, templateId, { personal });
    if (may.status !== "ok") return may;
    const stored = await selectStored(client, templateId);
    if (!stored) return { status: "not_found" as const };
    const seenFrom = await selectAnyPlace(client, may.workspaceId);
    return { ...may, stored, seenFrom };
  });
  if (found.status !== "ok") return found;
  const { stored, kind, workspaceId, seenFrom } = found;
  const name = normalizePlaceName(kind, rawName);
  if (!name) return { status: "invalid_name" };
  const { parts, version } = stored;
  const original = parts?.find((part) => part.kind === kind);
  if (!parts || !original) return { status: "unreadable" };
  const ids = new Map(
    parts.map((part) => [keyOf(part), randomUUID() as string]),
  );
  const id = ids.get(keyOf(original))!;
  const renewed = await renewParts(
    actor,
    { ...stored, parts },
    { ids, place: { kind, id }, seenFrom, isThere: false },
  );
  if (renewed.status !== "renewed") return renewed;
  const { copies } = renewed;
  if (kind === "base") {
    const all = Map.groupBy(renewed.parts, (part) => part.kind);
    return {
      ...{ status: "prepared", kind, workspaceId, name, personal, copies },
      template: { id: templateId, version },
      base: all.get("base")![0] as BasePart,
      apps: (all.get("base_app") ?? []) as AppPart[],
      entries: (all.get("base_entries") ?? []) as EntriesPart[],
    };
  }
  let isReady = false;
  try {
    const made = await makeParts(
      actor,
      renewed.parts,
      new Set(ids.values()),
      null,
    );
    if (made.status !== "made") return { status: "unreadable" };
    isReady = true;
    return {
      status: "prepared",
      ...{ kind, workspaceId, name, copies },
      template: { id: templateId, version },
      place: renewed.parts.find((part) => part.id === id) as PlacePart,
      tasks: renewed.parts.filter((part) => part.kind === "task"),
      ...{ pages: made.pages, boards: made.boards },
    };
  } finally {
    if (!isReady) await discardCopies(actor, copiesOf({ copies }));
  }
}

/** Throws a ConversionError when something has changed since it was prepared. */
export function createPlace(
  actor: Actor,
  prepared: PreparedPlace,
): Promise<CreatedPlace | PlaceUseRefusal> {
  const { workspaceId, name, template, copies } = prepared;
  return withSharedTransaction(actor, async (client) => {
    // The rights may have ended meanwhile.
    const may = await checkPlaceUse(
      client,
      template.id,
      prepared.kind === "base" ? prepared : undefined,
    );
    if (may.status !== "ok") return may;
    const version = await holdTemplate(client, template.id);
    if (version === null) return { status: "not_found" as const };
    if (version !== template.version) {
      throw new ConversionError("conversion_busy");
    }
    // Also keeps rules from running and people from being told.
    await muteWebhooks(client);
    if (prepared.kind === "base") {
      const created = await createBaseOf(client, actor, prepared);
      const copied = copiesOf(prepared).map((copy) => copy.id);
      if (created.status !== "created") return created;
      await recordCopies(client, copied);
      if (created.entries > 0 && (await findBuiltIn(client, template.id))) {
        await markBaseExamples(client, created.id);
      }
      return created;
    }
    const { kind, id, symbol, place } = prepared.place;
    const at = { workspaceId, projectId: id };
    // The project holds its lists from now on, which whoever deletes one locks behind this.
    if (kind === "project") {
      for (const catalog of LISTED_CATALOGS) {
        await lockCatalog(client, workspaceId, catalog);
      }
    }
    const made =
      kind === "project"
        ? await createProject(actor, workspaceId, name, null, id)
        : await createTeamspace(actor, workspaceId, {
            ...{ id, name, description: place.description },
          });
    if (made.status !== "created") {
      if (made.status === "forbidden" || made.status === "not_found") {
        return { status: made.status };
      }
      throw new Error(`The place was not made: ${made.status}`);
    }
    if (symbol) {
      const image = symbol.image?.content ?? null;
      await addSymbol(actor, { kind, id }, symbol, image);
    }
    const used = idsIn([
      place.project,
      prepared.tasks.map(({ type, fields }) => [type, fields]),
      prepared.pages.map(({ fields }) => fields),
    ]);
    const { ids, omitted } = await matchCatalogs(
      client,
      actor,
      workspaceId,
      kind === "project" ? id : null,
      place.catalogs,
      used,
    );
    if (kind === "project") {
      const listed = await giveLists(client, actor, at, place.catalogs, used);
      for (const [before, now] of listed) ids.set(before, now);
      await holdLists(client, id);
    }
    const types = new Map(
      place.catalogs.fields.map((field) => [field.id, field.type]),
    );
    const sections = await fillProject(actor, prepared, {
      ids,
      types,
      omitted,
    });
    const tasks = prepared.tasks.map((task): NewTask => {
      const { type, section, labels, fields } = task;
      return {
        ...task,
        type: type && (ids.get(type) ?? null),
        section: section && (sections.get(section) ?? null),
        labels: entriesWithIds(labels, ids),
        fields: fieldsWithIds(fields, ids),
      };
    });
    await insertTasks(client, actor, at, tasks);
    // In front of any lock of a file, as everybody who moves pages, files or folders takes them.
    await client.query(
      "SELECT app.lock_page_tree($1), app.lock_folder_tree($1)",
      [workspaceId],
    );
    await releaseUsed(client, copies, id);
    await placeFiles(client, actor, prepared);
    // Behind the tasks and in front of what the tasks name, so that references are found in both directions.
    await placeParts(client, actor, {
      ...{ workspaceId, place: { kind, id }, onto: null },
      boards: prepared.boards,
      pages: prepared.pages.map((page) => ({
        ...page,
        labels: entriesWithIds(page.labels, ids),
        fields: fieldsWithIds(page.fields, ids),
      })),
    });
    for (const page of prepared.pages) {
      await client.query("SELECT app.mute_page_content($1)", [page.id]);
    }
    await connectTasks(client, actor, at, tasks);
    if (place.project) {
      const { project } = place;
      const views = project.views.flatMap((view) => {
        const options = viewWithIds(view.options, types, ids);
        if (options) return [{ ...view, options }];
        omitted.push({ kind: "view", name: view.name });
        return [];
      });
      await insertSharedViews(client, actor, at, views);
      for (const rule of project.rules) {
        const next = ruleWithIds(rule, types, ids);
        if (!next || !(await addRule(actor, id, next))) {
          omitted.push({ kind: "rule", name: ruleName(rule) });
        }
      }
    }
    await recordCopies(
      client,
      copiesOf(prepared).map((copy) => copy.id),
    );
    return {
      status: "created" as const,
      ...{ kind, id, omitted },
      tasks: tasks.length,
      pages: prepared.pages.length,
      files: copiesOf(prepared).length,
      entries: 0,
    };
  });
}

/** What the project says about itself, its fields, instructions and sections. Returns the new ids of the sections. */
async function fillProject(
  actor: Actor,
  { name, place: { id, symbol, place } }: PreparedContent,
  {
    ids,
    types,
    omitted,
  }: {
    ids: Map<string, string>;
    types: Map<string, FieldType>;
    omitted: Omitted[];
  },
): Promise<Map<string, string>> {
  const sections = new Map<string, string>();
  const { project, description, catalogs } = place;
  if (!project) return sections;
  const nameOf = (field: string) =>
    catalogs.fields.find((it) => it.id === field)?.name ?? "";
  for (const binding of project.bindings) {
    const { fieldId, target, required, alwaysShown, defaultValue } = binding;
    const field = ids.get(fieldId);
    // It is among what was left out already.
    if (!field) continue;
    const value = valueWithIds(types.get(fieldId)!, defaultValue, ids);
    const input = { fieldId: field, target, required, alwaysShown };
    let bound = await bindField(actor, id, { ...input, defaultValue: value });
    if (bound.status === "invalid_default") {
      bound = await bindField(actor, id, { ...input, defaultValue: null });
    }
    if (bound.status !== "created" && bound.status !== "already_bound") {
      omitted.push({ kind: "field", name: nameOf(fieldId) });
    }
  }
  const { color, webLinks, sharing, historyAccess, hidesShortIds } = project;
  const changed = await changeProject(actor, id, {
    version: await versionOf(actor, id),
    ...{ description, webLinks, sharing, historyAccess, hidesShortIds },
    // The color of the symbol is that of the project, and setting this one would take it from the symbol.
    ...(!symbol?.color && { color }),
  });
  if (changed.status !== "changed") {
    throw new Error(`The project was not filled: ${changed.status}`);
  }
  const values = fieldsWithIds(project.values, ids);
  if (values.length > 0) {
    const filled = await changeProject(actor, id, {
      version: changed.project.version,
      customFields: Object.fromEntries(values.map((it) => [it.id, it.value])),
    });
    if (filled.status !== "changed") {
      const names = project.values.map((it) => nameOf(it.id));
      omitted.push(
        ...names.map((it) => ({ kind: "field" as const, name: it })),
      );
    }
  }
  if (project.instructions !== "") {
    const saved = await saveInstructions(
      actor,
      { kind: "project", id },
      { text: project.instructions, version: 0 },
    );
    // A token never writes them.
    if (saved.status !== "saved") omitted.push({ kind: "instructions", name });
  }
  for (const section of project.sections) {
    const created = await createSection(actor, id, { name: section.name });
    if (created.status !== "created") {
      throw new Error(`A section was not made: ${created.status}`);
    }
    sections.set(section.id, created.section.id);
  }
  return sections;
}

const versionOf = (actor: Actor, projectId: string): Promise<number> =>
  withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ version: number }>(
      "SELECT version FROM project WHERE id = $1",
      [projectId],
    );
    return rows[0]!.version;
  });

/** Makes the folders and puts the files of the storage into theirs. */
async function placeFiles(
  client: PoolClient,
  actor: Actor,
  { kind, place: { id, place } }: PreparedContent,
): Promise<void> {
  const folders = new Map<string, string>();
  // Each behind the one it is in.
  for (const { id: before, name, parentId } of place.folders) {
    const created = await createFileFolder(
      actor,
      { kind, id },
      { name, parentId: parentId && folders.get(parentId) },
    );
    if (created.status !== "created") {
      throw new Error(`A folder was not made: ${created.status}`);
    }
    folders.set(before, created.folder.id);
  }
  const placed = place.files.flatMap((file) => {
    const folder = file.folderId && folders.get(file.folderId);
    return folder ? [{ file: file.id, folder }] : [];
  });
  await client.query("SELECT app.return_files($1::uuid[], $2::uuid[])", [
    placed.map(({ file }) => file),
    placed.map(({ folder }) => folder),
  ]);
}

/** Switched off, because it would act for somebody who has not looked at it yet. False when the actor cannot have it. */
async function addRule(
  actor: Actor,
  projectId: string,
  rule: Parameters<typeof createAutomation>[2],
): Promise<boolean> {
  const made = await createAutomation(actor, projectId, rule);
  if (made.status !== "created") return false;
  const { id, version } = made.automation;
  const off = { active: false, version };
  const changed = await changeAutomation(actor, projectId, id, off);
  if (changed.status !== "changed") {
    throw new Error(`A rule was not switched off: ${changed.status}`);
  }
  return true;
}
