import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { areCurrent, type FileCopy } from "@/lib/files";
import { ConversionError } from "@/lib/pages/collab";
import type { AdministrationDenied } from "@/lib/permissions";
import { copyAll, releaseTemplateCopies, type FilesRefusal } from "./files";
import { gatherBoards, gatherPages, type GatherRefusal } from "./gather";
import { gatherBase } from "./gather-base";
import { gatherPlace, type HiddenParts } from "./gather-place";
import { keyOf, selectOutside } from "./outside";
import {
  parentKindOf,
  TEMPLATE_FORMAT_VERSION,
  toRow,
  type Part,
} from "./parts";
import { selectTemplate, type Template } from "./read";
import { relinkAddress, relinkPart, targetsOf } from "./relink";
import {
  isPlaceTemplate,
  normalizeTemplateDescription,
  normalizeTemplateName,
  TEMPLATE_DESCRIPTION_MAX_LENGTH,
  TEMPLATE_NAME_MAX_LENGTH,
  type Omitted,
  type TemplatePart,
} from "./rules";
import {
  checkChange,
  checkSource,
  lockTemplate,
  UUID,
  type SourceAccess,
  type TemplateSource,
} from "./shared";

/**
 * Saving the current content of pages, of a board or of a whole project, teamspace or base as a template, all or nothing, and
 * saving one anew. Every member of the workspace sees a template, so it needs project.manage in the place of the
 * original, which in a personal area only its owner has. It holds what the actor sees: anything else becomes a text without a name. Reading, converting and
 * copying comes in front of the transaction.
 */

export type InvalidTemplate = {
  status: "invalid";
  field: "name" | "description";
  message: string;
};
export type SaveRefusal =
  Exclude<SourceAccess, { status: "ok" }> | GatherRefusal | FilesRefusal;

/** What of a project, teamspace or base did not come along. Only whoever saves it is told, the template keeps nothing of it. */
export type SavedWithout = { hidden: HiddenParts; omitted: Omitted[] };

/** withSubpages counts for a page, leavesOut for a project or teamspace, withEntries for a base and only there. */
export type TemplateChoice = {
  withSubpages: boolean;
  leavesOut: TemplatePart[];
  withEntries: boolean;
};
export type PreparedTemplate = SavedWithout & {
  status: "prepared";
  source: TemplateSource;
  choice: TemplateChoice;
  /** Where the originals were. */
  placeId: string;
  originals: string[];
  parts: Part[];
  /** Of the files that the parts show. */
  copies: FileCopy[];
};

/** For a name and a description that are not there: they stay as they are. */
export function checkAbout(about: {
  name?: string;
  description?: string;
}): { status: "ok"; name?: string; description?: string } | InvalidTemplate {
  const name =
    about.name === undefined ? undefined : normalizeTemplateName(about.name);
  if (name === null) {
    return {
      status: "invalid",
      field: "name",
      message: `The name is empty, longer than ${TEMPLATE_NAME_MAX_LENGTH} characters or holds control characters.`,
    };
  }
  const description =
    about.description === undefined
      ? undefined
      : normalizeTemplateDescription(about.description);
  if (description === null) {
    return {
      status: "invalid",
      field: "description",
      message: `The description is longer than ${TEMPLATE_DESCRIPTION_MAX_LENGTH} characters or holds control characters.`,
    };
  }
  return { status: "ok", name, description };
}

/**
 * Everything that saveTemplate and replaceTemplate need. Whoever calls it passes the copies on to discardCopies in the
 * end. Throws a ConversionError when there is no time to read the pages, and a BoardStateError when a board is damaged.
 */
export async function prepareTemplate(
  actor: Actor,
  { kind, id }: TemplateSource,
  { workspaceId, ...choice }: TemplateChoice & { workspaceId: string },
): Promise<PreparedTemplate | SaveRefusal> {
  if (!UUID.test(id)) return { status: "not_found" };
  const source = { kind, id: id.toLowerCase() };
  const access = await withActingAccount(actor, (client) =>
    checkSource(client, source),
  );
  if (access.status !== "ok") return access;
  if (access.workspaceId !== workspaceId.toLowerCase()) {
    return { status: "not_found" };
  }
  const { placeId } = access;
  if (choice.withEntries && !(await mayTakeEntries(actor, access))) {
    return { status: "forbidden" };
  }
  const gathered =
    kind === "base"
      ? await gatherBase(actor, source.id, choice)
      : isPlaceTemplate(kind)
        ? await gatherPlace(actor, { kind, id: source.id }, choice.leavesOut)
        : kind === "page"
          ? await gatherPages(actor, [source.id], choice)
          : await gatherBoards(actor, [source.id]);
  if (gathered.status !== "ok") return gathered;
  const { hidden, omitted } = {
    ...{ hidden: { subtasks: 0, parents: 0, dependencies: 0 }, omitted: [] },
    ...gathered,
  };
  const sealed = await sealParts(actor, access, gathered.parts);
  if (sealed.status !== "sealed") return sealed;
  return {
    status: "prepared",
    ...{ source, choice, placeId, hidden, omitted },
    originals: gathered.parts.flatMap((part) =>
      ["page", "board", "task"].includes(part.kind) ? [part.id] : [],
    ),
    parts: sealed.parts,
    copies: sealed.copies,
  };
}

/** The policy of app.template shows one with entries only to a token that reaches all places that their files can be in. */
const mayTakeEntries = (
  actor: Actor,
  { workspaceId }: { workspaceId: string },
): Promise<boolean> =>
  withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ may: boolean }>(
      "SELECT app.token_covers_workspace($1, ARRAY['project', 'teamspace']) AS may",
      [workspaceId],
    );
    return rows[0]!.may;
  });

/** Gives parts of any kinds ids of their own, by which they name each other from now on, and copies of their files. */
async function sealParts(
  actor: Actor,
  { workspaceId, placeId }: { workspaceId: string; placeId: string },
  gathered: Part[],
): Promise<
  { status: "sealed"; parts: Part[]; copies: FileCopy[] } | FilesRefusal
> {
  const ids = new Map<string, string>(
    gathered.map((part) => [keyOf(part), randomUUID()]),
  );
  const targets = gathered
    .flatMap(targetsOf)
    .filter((target) => !ids.has(keyOf(target)));
  const { seen, sources } = await withActingAccount(actor, (client) =>
    selectOutside(client, placeId, targets, { except: null }),
  );
  const copied = await copyAll(actor, placeId, [{ sources }]);
  if (copied.status !== "copied") return copied;
  const [copies = []] = copied.copies;
  for (const { source, id } of copies) {
    ids.set(keyOf({ kind: "file", id: source }), id);
  }
  const { publicUrl } = readAuthEnv();
  const parts = gathered.map((part) => ({
    ...relinkPart(part, {
      target: (target) =>
        ids.get(keyOf(target)) ?? (seen.has(keyOf(target)) ? target.id : null),
      address: relinkAddress(publicUrl, workspaceId, null, (it) =>
        ids.get(keyOf(it)),
      ),
    }),
    id: ids.get(keyOf(part))!,
    parentId:
      part.parentId &&
      ids.get(keyOf({ kind: parentKindOf(part.kind), id: part.parentId }))!,
  }));
  return { status: "sealed", parts, copies };
}

/**
 * Checks everything again that may have changed since it was prepared. Throws a ConversionError when the originals or
 * their files are not where and what they were.
 */
async function checkPrepared(
  client: PoolClient,
  { source, placeId, originals, copies }: PreparedTemplate,
): Promise<SourceAccess> {
  await client.query("SELECT app.hold_template_source($1, $2)", [
    source.kind,
    source.id,
  ]);
  const access = await checkSource(client, source);
  if (access.status !== "ok") return access;
  const { rows } = await client.query<{ count: number }>(
    `SELECT ((SELECT count(*) FROM page WHERE id = ANY ($1::uuid[]) AND place_id = $2)
           + (SELECT count(*) FROM board WHERE id = ANY ($1::uuid[]) AND place_id = $2)
           + (SELECT count(*) FROM task_project WHERE task_id = ANY ($1::uuid[]) AND project_id = $2))::integer AS count`,
    [originals, placeId],
  );
  if (
    rows[0]!.count < originals.length ||
    !(await areCurrent(client, copies))
  ) {
    throw new ConversionError("conversion_busy");
  }
  return access;
}

/** Per statement. Their contents can be large. */
const ROWS = 100;

/** Each behind its parent, whatever the order of the parts, which only the position tells. */
function parentsFirst<P extends { id: string; parentId: string | null }>(
  parts: readonly P[],
): P[] {
  const byParent = Map.groupBy(parts, ({ parentId }) => parentId);
  const sorted = [...(byParent.get(null) ?? [])];
  for (const { id } of sorted) sorted.push(...(byParent.get(id) ?? []));
  return sorted;
}

async function insertParts(
  client: PoolClient,
  workspaceId: string,
  templateId: string,
  { parts, copies }: PreparedTemplate,
): Promise<void> {
  await releaseTemplateCopies(client, copies, { templateId });
  const sorted = parentsFirst(
    parts.map((part, position) => ({ ...part, position })),
  );
  for (let from = 0; from < sorted.length; from += ROWS) {
    const rows = sorted
      .slice(from, from + ROWS)
      .map(({ position, ...part }) => ({ ...toRow(part as Part), position }));
    const all = <K extends keyof (typeof rows)[number]>(key: K) =>
      rows.map((row) => row[key]);
    await client.query(
      `INSERT INTO template_part (template_id, workspace_id, id, kind, parent_id, position, title, format, details,
                                  content, symbol_image, symbol_image_type)
       SELECT $1, $2, r.* FROM (
         SELECT id, kind, parent_id, position, title, format, details::jsonb, content::json, image, image_type
           FROM unnest($3::uuid[], $4::text[], $5::uuid[], $6::integer[], $7::text[], $8::integer[], $9::text[],
                       $10::text[], $11::bytea[], $12::text[])
             AS u (id, kind, parent_id, position, title, format, details, content, image, image_type)) r`,
      [
        ...[templateId, workspaceId, all("id"), all("kind"), all("parentId")],
        ...[all("position"), all("title"), all("format")],
        ...[rows.map(({ details }) => JSON.stringify(details)), all("content")],
        ...[all("symbolImage"), all("symbolImageType")],
      ],
    );
  }
}

export type SaveTemplateResult =
  | ({ status: "saved"; template: Template } & SavedWithout)
  | InvalidTemplate
  | Exclude<SourceAccess, { status: "ok" }>;

/** Throws a ConversionError when something has changed since it was prepared. */
export async function saveTemplate(
  actor: Actor,
  prepared: PreparedTemplate,
  input: { name: string; description?: string },
): Promise<SaveTemplateResult> {
  const about = checkAbout(input);
  if (about.status !== "ok") return about;
  return withSharedTransaction(actor, async (client) => {
    const access = await checkPrepared(client, prepared);
    if (access.status !== "ok") return access;
    const { workspaceId } = access;
    const { source, choice, hidden, omitted } = prepared;
    const id = randomUUID();
    await client.query(
      `INSERT INTO template (id, workspace_id, kind, name, description, format, source_id, with_subpages,
                             leaves_out, with_entries, created_by, created_by_token)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        ...[id, workspaceId, source.kind, about.name, about.description ?? ""],
        ...[TEMPLATE_FORMAT_VERSION, source.id, choice.withSubpages],
        ...[choice.leavesOut, choice.withEntries],
        ...[actor.accountId, actor.tokenId ?? null],
      ],
    );
    await insertParts(client, workspaceId, id, prepared);
    return {
      status: "saved" as const,
      template: (await selectTemplate(client, id))!,
      ...{ hidden, omitted },
    };
  });
}

export type ReplaceRefusal =
  | { status: AdministrationDenied }
  /** The original is gone, or the actor does not see it. */
  | { status: "source_gone" }
  | Exclude<SaveRefusal, { status: "not_found" }>;

/** As prepareTemplate, from what the template was saved from, with the choice it was saved with. */
export async function prepareReplacement(
  actor: Actor,
  templateId: string,
): Promise<PreparedTemplate | ReplaceRefusal> {
  const access = await withActingAccount(actor, (client) =>
    checkChange(client, actor, templateId),
  );
  if (access.status !== "ok") return access;
  const { source, withSubpages, leavesOut, withEntries, workspaceId } = access;
  const how = { withSubpages, leavesOut, withEntries, workspaceId };
  const prepared = await prepareTemplate(actor, source, how);
  return prepared.status === "not_found" ? { status: "source_gone" } : prepared;
}

/**
 * Takes the current content of the original into the template. What was made of the template before stays as it is.
 * Throws a ConversionError when something has changed since it was prepared.
 */
export function replaceTemplate(
  actor: Actor,
  templateId: string,
  version: number,
  prepared: PreparedTemplate,
): Promise<
  | ({ status: "replaced"; template: Template } & SavedWithout)
  | ReplaceRefusal
  | VersionConflict
> {
  return withSharedTransaction(actor, async (client) => {
    const access = await checkChange(client, actor, templateId);
    if (access.status !== "ok") return access;
    const refused = await lockTemplate(client, templateId, version);
    if (refused) return refused;
    const source = await checkPrepared(client, prepared);
    if (source.status === "not_found") return { status: "source_gone" };
    if (source.status !== "ok") return source;
    await client.query("SELECT app.empty_template($1)", [templateId]);
    await insertParts(client, access.workspaceId, templateId, prepared);
    await client.query(
      "UPDATE template SET format = $2, saved_at = now() WHERE id = $1",
      [templateId, TEMPLATE_FORMAT_VERSION],
    );
    return {
      status: "replaced" as const,
      template: (await selectTemplate(client, templateId))!,
      ...{ hidden: prepared.hidden, omitted: prepared.omitted },
    };
  });
}
