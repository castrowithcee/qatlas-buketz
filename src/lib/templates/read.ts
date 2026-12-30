import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import type { OpenBoard } from "@/lib/boards";
import { viewOf } from "@/lib/boards/format";
import { withActingAccount } from "@/lib/db";
import { selectCopyable, type CopySource } from "@/lib/files";
import { withTemplateFiles } from "@/lib/files/in-template";
import { selectFileStates } from "@/lib/files/states";
import { convertContent, type ContentFormat } from "@/lib/pages/content-read";
import type { Heading } from "@/lib/pages/format/html";
import { instant, personSql, type ActorAccount } from "@/lib/tasks/sql";
import {
  readParts,
  TEMPLATE_FORMAT_VERSION,
  type EntriesPart,
  type Part,
  type PartBaseField,
  type PartRow,
} from "./parts";
import type { TemplateKind, TemplatePart } from "./rules";
import { isMember, selectAnyPlace, UUID } from "./shared";

/**
 * The templates of a workspace, for every member who is no guest. Row level security shows nobody else that there is
 * one. What a content names outside of its template has a title only as far as the reader sees it now.
 */

export type Template = {
  id: string;
  workspaceId: string;
  kind: TemplateKind;
  name: string;
  description: string;
  /** How many pages and boards it is made of. */
  parts: number;
  tasks: number;
  /** How many a base has. */
  tables: number;
  /** How many apps a base has. None for a token that could not read their drafts either. */
  apps: number;
  /** How many of its entries came along. */
  entries: number;
  /** How many files of its own it has. */
  files: number;
  withSubpages: boolean;
  /** What of a project or teamspace was not to be saved. */
  leavesOut: TemplatePart[];
  /** Whether a base was to be saved with its entries. */
  withEntries: boolean;
  /** Null when the account is gone. */
  createdBy: ActorAccount | null;
  createdByAgent: boolean;
  createdAt: string;
  /** When its content was taken from the original. */
  savedAt: string;
  version: number;
  /** Whether the actor may rename and delete it. */
  mayChange: boolean;
  /** Whether it may also save it anew from the original, which is still there then. */
  mayReplace: boolean;
};

const COLUMNS = `t.id, t.workspace_id AS "workspaceId", t.kind, t.name, t.description,
  (SELECT count(*)::integer FROM template_part p WHERE p.template_id = t.id AND p.kind IN ('page', 'board')) AS parts,
  (SELECT count(*)::integer FROM template_part p WHERE p.template_id = t.id AND p.kind = 'task') AS tasks,
  COALESCE((SELECT CASE WHEN p.format <= ${TEMPLATE_FORMAT_VERSION} THEN json_array_length(p.content -> 'tables') END
              FROM template_part p WHERE p.template_id = t.id AND p.kind = 'base'), 0) AS tables,
  (SELECT count(*)::integer FROM template_part p WHERE p.template_id = t.id AND p.kind = 'base_app') AS apps,
  (SELECT COALESCE(sum((p.details ->> 'count')::integer), 0)::integer
     FROM template_part p WHERE p.template_id = t.id AND p.kind = 'base_entries') AS entries,
  (SELECT count(*)::integer FROM file f WHERE f.template_id = t.id) AS files,
  t.with_subpages AS "withSubpages", t.leaves_out AS "leavesOut", t.with_entries AS "withEntries",
  ${personSql("t.created_by")} AS "createdBy",
  t.created_by_token IS NOT NULL AS "createdByAgent", ${instant("t.created_at")} AS "createdAt",
  ${instant("t.saved_at")} AS "savedAt", t.version, m.may AS "mayChange",
  m.may AND app.may_save_template(t.workspace_id, t.kind, t.source_id) AS "mayReplace"`;
const FROM = `template t CROSS JOIN LATERAL (
    SELECT app.may_change_template(t.workspace_id, t.kind, t.created_by) AS may OFFSET 0) m`;

/** Whether the actor is a member of the workspace who sees its templates, which a guest never does. */
export function seesTemplates(
  actor: Actor,
  workspaceId: string,
): Promise<boolean> {
  if (!UUID.test(workspaceId)) return Promise.resolve(false);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ sees: boolean }>(
      "SELECT app.sees_template($1, 'page') AS sees",
      [workspaceId],
    );
    return rows[0]!.sees;
  });
}

export type TemplateCursor = { name: string; id: string };

/** By name. Null when the actor is no member of the workspace, and none at all for a guest. */
export function listTemplates(
  actor: Actor,
  workspaceId: string,
  input: {
    limit: number;
    after: TemplateCursor | null;
    /** In the name or the description, whatever its case. */
    search?: string;
    kind?: TemplateKind;
  },
): Promise<{ items: Template[]; next: TemplateCursor | null } | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  const { limit, after, search, kind } = input;
  return withActingAccount(actor, async (client) => {
    if (!(await isMember(client, workspaceId))) return null;
    // One extra row tells whether another page follows.
    const { rows } = await withTemplateFiles(client, () =>
      client.query<Template & { sortKey: string }>(
        `SELECT ${COLUMNS}, lower(t.name) AS "sortKey" FROM ${FROM}
          WHERE t.workspace_id = $1 AND ($2::text IS NULL OR t.kind = $2)
            AND ($3::text IS NULL OR strpos(lower(t.name || E'\\n' || t.description), lower($3)) > 0)
            AND ($4::text IS NULL OR (lower(t.name), t.id) > ($4, $5::uuid))
          ORDER BY lower(t.name), t.id LIMIT $6`,
        [
          workspaceId,
          kind ?? null,
          search?.trim().replace(/\s+/g, " ") || null,
          after?.name ?? null,
          after?.id ?? null,
          limit + 1,
        ],
      ),
    );
    const last = rows.length > limit ? { ...rows[limit - 1]! } : null;
    return {
      items: rows.slice(0, limit).map((row) => {
        const item: Template & { sortKey?: string } = row;
        delete item.sortKey;
        return item;
      }),
      next: last && { name: last.sortKey, id: last.id },
    };
  });
}

export async function selectTemplate(
  client: PoolClient,
  templateId: string,
): Promise<Template | null> {
  const { rows } = await withTemplateFiles(client, () =>
    client.query<Template>(`SELECT ${COLUMNS} FROM ${FROM} WHERE t.id = $1`, [
      templateId,
    ]),
  );
  return rows[0] ?? null;
}

/** What a part is called and where it belongs, each behind its parent. */
export type PartOutline = {
  id: string;
  kind: "page" | "board";
  parentId: string | null;
  title: string;
};

/** A table of a base in a template, as far as a preview shows it. */
export type TemplateTable = {
  id: string;
  name: string;
  description: string;
  /** In their order, the first one names the entries. */
  fields: Pick<PartBaseField, "id" | "name" | "type">[];
};

/** An app over the base in a template, as far as a preview shows it. */
export type TemplateApp = { id: string; name: string; description: string };

/** None for a template that a newer version of the app has saved. */
async function selectTables(
  client: PoolClient,
  templateId: string,
): Promise<TemplateTable[]> {
  const { rows } = await client.query<TemplateTable>(
    `SELECT u.t ->> 'id' AS id, u.t ->> 'name' AS name, u.t ->> 'description' AS description,
            (SELECT json_agg(json_build_object('id', f ->> 'id', 'name', f ->> 'name', 'type', f ->> 'type') ORDER BY n)
               FROM json_array_elements(u.t -> 'fields') WITH ORDINALITY AS o (f, n)) AS fields
       FROM template_part p CROSS JOIN LATERAL json_array_elements(p.content -> 'tables') WITH ORDINALITY AS u (t, n)
      WHERE p.template_id = $1 AND p.kind = 'base' AND p.format <= $2 ORDER BY u.n`,
    [templateId, TEMPLATE_FORMAT_VERSION],
  );
  return rows;
}

/**
 * The template with the outline of its pages and boards, and of a base its tables and apps. Its tasks can be thousands,
 * see listTemplateTasks.
 */
export function getTemplate(
  actor: Actor,
  templateId: string,
): Promise<
  | (Template & {
      outline: PartOutline[];
      structure: TemplateTable[];
      appOutline: TemplateApp[];
    })
  | null
> {
  if (!UUID.test(templateId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const template = await selectTemplate(client, templateId);
    if (!template) return null;
    const { rows } = await client.query<PartOutline>(
      `SELECT id, kind, parent_id AS "parentId", title FROM template_part
        WHERE template_id = $1 AND kind IN ('page', 'board') ORDER BY position`,
      [templateId],
    );
    const structure =
      template.kind === "base" ? await selectTables(client, templateId) : [];
    const apps = await client.query<TemplateApp>(
      `SELECT id, title AS name, details ->> 'description' AS description FROM template_part
        WHERE template_id = $1 AND kind = 'base_app' ORDER BY position`,
      [templateId],
    );
    return { ...template, outline: rows, structure, appOutline: apps.rows };
  });
}

/** What a task of a template shows in a list. */
export type TemplateTask = {
  id: string;
  /** The task above it. */
  parentId: string | null;
  title: string;
};

/** The tasks of the template in their order. after: the position of the last one before. Null without the template. */
export function listTemplateTasks(
  actor: Actor,
  templateId: string,
  { limit, after }: { limit: number; after: number | null },
): Promise<{ items: TemplateTask[]; next: number | null } | null> {
  if (!UUID.test(templateId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const found = await client.query("SELECT 1 FROM template WHERE id = $1", [
      templateId,
    ]);
    if (!found.rows[0]) return null;
    const { rows } = await client.query<TemplateTask & { position: number }>(
      `SELECT id, parent_id AS "parentId", title, position FROM template_part
        WHERE template_id = $1 AND kind = 'task' AND ($2::integer IS NULL OR position > $2)
        ORDER BY position LIMIT $3`,
      [templateId, after, limit + 1],
    );
    return {
      items: rows
        .slice(0, limit)
        .map(({ id, parentId, title }) => ({ id, parentId, title })),
      next: rows.length > limit ? rows[limit - 1]!.position : null,
    };
  });
}

export type StoredTemplate = {
  workspaceId: string;
  kind: TemplateKind;
  version: number;
  /** Null when a newer version of the app has saved it. */
  parts: Part[] | null;
  files: CopySource[];
};

/** The parts with the content of the template, or one of them. */
const PARTS = `SELECT id, kind, parent_id AS "parentId", title, format, details, content::text AS content,
            symbol_image AS "symbolImage", symbol_image_type AS "symbolImageType", position
       FROM template_part WHERE template_id = $1`;

/** Everything of the template, or one of its parts. Null when the actor sees none. */
export async function selectStored(
  client: PoolClient,
  templateId: string,
  partId?: string,
  /** Those of a base can be many megabytes. */
  { withEntries = true } = {},
): Promise<StoredTemplate | null> {
  const found = await client.query<{
    workspaceId: string;
    kind: TemplateKind;
    version: number;
    format: number;
  }>(
    `SELECT workspace_id AS "workspaceId", kind, version, format FROM template WHERE id = $1`,
    [templateId],
  );
  if (!found.rows[0]) return null;
  const { format, ...template } = found.rows[0];
  const { rows } = await client.query<PartRow>(
    `${PARTS} AND ($2::uuid IS NULL OR id = $2) AND ($3 OR kind <> 'base_entries') ORDER BY position`,
    [templateId, partId ?? null, withEntries],
  );
  const files = await withTemplateFiles(client, async () => {
    const own = await client.query<{ id: string }>(
      "SELECT id FROM file WHERE template_id = $1",
      [templateId],
    );
    return selectCopyable(
      client,
      own.rows.map(({ id }) => id),
    );
  });
  return { ...template, parts: readParts(format, rows), files };
}

/** The next part with entries of a base behind this position. Null at the end. */
export async function selectEntriesPart(
  client: PoolClient,
  templateId: string,
  after: number,
): Promise<{ part: EntriesPart; position: number } | null> {
  const { rows } = await client.query<PartRow & { position: number }>(
    `${PARTS} AND kind = 'base_entries' AND format <= $3 AND position > $2 ORDER BY position LIMIT 1`,
    [templateId, after, TEMPLATE_FORMAT_VERSION],
  );
  if (!rows[0]) return null;
  const { position, ...row } = rows[0];
  const [part] = readParts(row.format, [row])!;
  return { part: part as EntriesPart, position };
}

export type PartRefusal = {
  status:
    | "not_found"
    /** A newer version of the app has saved it. */
    | "newer_format";
};

async function openPart(actor: Actor, templateId: string, partId: string) {
  if (!UUID.test(templateId) || !UUID.test(partId)) return null;
  return withActingAccount(actor, async (client) => {
    const stored = await selectStored(client, templateId, partId);
    if (!stored) return null;
    const { workspaceId, parts, files } = stored;
    const placeId = await selectAnyPlace(client, workspaceId);
    // Those that a reference in a page can name.
    const named = await client.query<{
      kind: Exclude<Part["kind"], "base_app" | "base_entries">;
      id: string;
      title: string;
    }>(
      "SELECT kind, id, title FROM template_part WHERE template_id = $1 AND kind NOT IN ('base_app', 'base_entries')",
      [templateId],
    );
    const own = await withTemplateFiles(client, async () => {
      const ids = files.map(({ id }) => id);
      const { rows } = await client.query<{ id: string; title: string }>(
        "SELECT id, name AS title FROM file WHERE id = ANY ($1::uuid[])",
        [ids],
      );
      return {
        titles: [
          ...named.rows,
          ...rows.map((file) => ({ kind: "file" as const, ...file })),
        ],
        scans: await selectFileStates(client, ids),
      };
    });
    return { parts, own, placeId };
  });
}

/**
 * The content of a page of the template in UTF-8, as the reader may see it. Other pages of the template have their title
 * and no address. live: HTML names the bases and apps in it, as readPageContent. Throws a ConversionError when there is
 * no time for the conversion.
 */
export async function readTemplatePage(
  actor: Actor,
  templateId: string,
  partId: string,
  format: ContentFormat,
  how: { embedded?: boolean; live?: boolean } = {},
): Promise<
  | { status: "ok"; body: Uint8Array<ArrayBuffer>; headings?: Heading[] }
  | PartRefusal
> {
  const opened = await openPart(actor, templateId, partId);
  if (!opened) return { status: "not_found" };
  if (!opened.parts) return { status: "newer_format" };
  const [part] = opened.parts;
  if (part?.kind !== "page") return { status: "not_found" };
  const json = JSON.stringify(part.page);
  const { placeId, own } = opened;
  return {
    status: "ok",
    ...(await convertContent(actor, placeId, { json }, format, how, own)),
  };
}

/** A board of the template, from back to front. An image without a file is one that the reader does not see. */
export async function openTemplateBoard(
  actor: Actor,
  templateId: string,
  partId: string,
): Promise<({ status: "ok" } & OpenBoard) | PartRefusal> {
  const opened = await openPart(actor, templateId, partId);
  if (!opened) return { status: "not_found" };
  if (!opened.parts) return { status: "newer_format" };
  const [part] = opened.parts;
  if (part?.kind !== "board") return { status: "not_found" };
  return {
    status: "ok",
    look: part.look,
    revision: 0,
    elements: viewOf(part.elements),
  };
}
