import type { AppDocument } from "@/lib/apps/format";
import type { Actor } from "@/lib/auth/actor";
import { appStateOf, viewOf, writeExcalidraw } from "@/lib/boards/format";
import { withActingAccount } from "@/lib/db";
import { withTemplateFiles } from "@/lib/files/in-template";
import type { FieldValues } from "@/lib/fields/values";
import { ruleOfWorkflow, type AnyRule } from "@/lib/automations/as-workflow";
import type { Target } from "@/lib/pages/collab";
import {
  readTemplatePageForExport,
  type ExportedContent,
} from "@/lib/pages/export";
import { PRIVATE_PLACES } from "@/lib/places/private";
import type { ExportedSymbol } from "@/lib/symbols/export";
import type { ActorAccount } from "@/lib/tasks/sql";
import {
  entriesOf,
  type AppPart,
  type BaseContent,
  type PartEntry,
  type PartWorkflow,
  type PlaceContent,
  type TaskPart,
} from "./parts";
import { selectEntriesPart, selectStored, selectTemplate } from "./read";
import type { TemplateKind, TemplatePart } from "./rules";

export type ExportedPart = ExportedContent & {
  id: string;
  kind: "page" | "board";
  parentId: string | null;
  title: string;
  /** Of a page, null of a board. */
  labels: string[] | null;
  customFields: FieldValues | null;
  symbol: ExportedSymbol | null;
};
type Shown = { title: string; symbol: ExportedSymbol | null };
type WithRules<T, Rule> = T & { rules: Rule[] };
/** The published workflows that are rules, in the form that the file had before it knew workflows. */
const rulesOf = <T extends PartWorkflow>(workflows: T[]) =>
  workflows.flatMap(({ name, published, draft, ...rest }) => {
    void [name, draft];
    const rule = published && ruleOfWorkflow(published);
    return rule ? [{ ...rest, ...rule }] : [];
  });
export type ExportedTemplate = {
  id: string;
  kind: TemplateKind;
  name: string;
  description: string;
  createdAt: string;
  savedAt: string;
  createdBy: ActorAccount | null;
  createdByAgent: boolean;
  /** A newer version of the app has saved it, so its parts are missing. */
  partsUnreadable: boolean;
  parts: ExportedPart[];
  leavesOut: TemplatePart[];
  withEntries: boolean;
  /** Of a project or teamspace what belongs to it itself, null of any other. */
  place:
    | (Omit<PlaceContent, "project"> & {
        project: WithRules<
          NonNullable<PlaceContent["project"]>,
          AnyRule
        > | null;
      } & Shown)
    | null;
  /** Of a base its structure, null of any other. For its entries see listTemplateEntriesForExport. */
  base: (WithRules<BaseContent, AnyRule & { id: string }> & Shown) | null;
  /** The apps of a base. None for a token that could not read their drafts either. */
  apps: (Pick<AppPart, "id" | "title" | "symbol" | "description"> & {
    document: AppDocument;
  })[];
  /** In the order of the project, whatever is below another one. */
  tasks: Omit<TaskPart, "kind" | "symbol">[];
  files: {
    id: string;
    name: string;
    contentType: string;
    size: number;
    version: number;
  }[];
};

/** The next one after this id, for an export of the workspace. A guest gets none. */
export async function listTemplatesForExport(
  actor: Actor,
  workspaceId: string,
  after: string | null,
): Promise<{ items: ExportedTemplate[]; next: string | null }> {
  const found = await withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM template WHERE workspace_id = $1 AND ($2::uuid IS NULL OR id > $2) ORDER BY id LIMIT 1`,
      [workspaceId, after],
    );
    if (!rows[0]) return null;
    const { id } = rows[0];
    const template = await selectTemplate(client, id);
    const stored = await selectStored(client, id, undefined, {
      withEntries: false,
    });
    if (!template || !stored) return null;
    // From a place of the team, so that nothing of a personal area counts as seen.
    const place = await client.query<{ id: string }>(
      `SELECT id FROM place WHERE workspace_id = $1 AND id NOT IN (${PRIVATE_PLACES})
        ORDER BY kind = 'base', id LIMIT 1`,
      [workspaceId],
    );
    const files = await withTemplateFiles(client, () =>
      client.query<ExportedTemplate["files"][number]>(
        `SELECT f.id, f.name, v.content_type AS "contentType", v.size::double precision AS size, v.number AS version
           FROM file f JOIN file_version v ON v.file_id = f.id AND v.number = f.version
          WHERE f.template_id = $1 ORDER BY f.id`,
        [id],
      ),
    );
    const placeId = place.rows[0]?.id ?? workspaceId;
    // Rules are read at the original only by who manages the base.
    const managed = await client.query<{ may: boolean }>(
      "SELECT app.token_manages_templates($1, 'base') AS may",
      [workspaceId],
    );
    const seesRules = managed.rows[0]!.may;
    return { template, stored, placeId, seesRules, files: files.rows };
  });
  if (!found) return { items: [], next: null };
  const { template, stored, placeId, seesRules, files } = found;
  const own: Target[] = [
    ...(stored.parts ?? []).flatMap(({ kind, id }) =>
      kind === "base_entries" || kind === "base_app" ? [] : [{ kind, id }],
    ),
    ...files.map(({ id }) => ({ kind: "file" as const, id })),
  ];
  const parts: ExportedPart[] = [];
  const tasks: ExportedTemplate["tasks"] = [];
  let place: ExportedTemplate["place"] = null;
  let base: ExportedTemplate["base"] = null;
  const apps: ExportedTemplate["apps"] = [];
  for (const part of stored.parts ?? []) {
    if (part.kind === "base_entries") continue;
    const { id, parentId, title, symbol } = part;
    if (part.kind === "task") {
      const { labels, type, priority, milestone, fields, section } = part;
      const { description, blockedBy, files, created } = part;
      tasks.push({
        ...{ id, parentId, title, description, labels, type, priority },
        ...{ milestone, fields, section, blockedBy, files, created },
      });
      continue;
    }
    if (part.kind === "base") {
      const workflows = seesRules ? part.base.workflows : [];
      const rules = rulesOf(workflows);
      base = { title, symbol, ...part.base, workflows, rules };
      continue;
    }
    if (part.kind === "base_app") {
      const { description, app } = part;
      apps.push({ id, title, symbol, description, document: app });
      continue;
    }
    if (part.kind !== "page" && part.kind !== "board") {
      const { project } = part.place;
      place = {
        ...{ title, symbol, ...part.place },
        project: project && { ...project, rules: rulesOf(project.workflows) },
      };
      continue;
    }
    const { kind } = part;
    parts.push({
      ...{ id, kind, parentId, title, symbol },
      labels: part.kind === "page" ? part.labels : null,
      customFields:
        part.kind === "page"
          ? Object.fromEntries(part.fields.map((it) => [it.id, it.value]))
          : null,
      ...(part.kind === "page"
        ? await readTemplatePageForExport(
            actor,
            placeId,
            { id, json: JSON.stringify(part.page) },
            own,
          )
        : {
            content: writeExcalidraw(
              viewOf(part.elements),
              appStateOf(part.look),
              (file) => files.some((it) => it.id === file.toLowerCase()),
            ).json,
            contentUnreadable: false,
          }),
    });
  }
  const { id, kind, name, description, createdAt, savedAt } = template;
  const { createdBy, createdByAgent, leavesOut, withEntries } = template;
  return {
    items: [
      {
        ...{ id, kind, name, description, createdAt, savedAt },
        ...{ createdBy, createdByAgent, parts, files },
        ...{ leavesOut, withEntries, place, base, apps, tasks },
        partsUnreadable: stored.parts === null,
      },
    ],
    next: id,
  };
}

export type ExportedTemplateEntry = Required<Omit<PartEntry, "id">> & {
  id: string;
  /** Of the table in the template. */
  tableId: string;
};

/** The entries of the template of a base, some of a table at once. */
export function listTemplateEntriesForExport(
  actor: Actor,
  templateId: string,
  after: number | null,
): Promise<{ items: ExportedTemplateEntry[]; next: number | null }> {
  return withActingAccount(actor, async (client) => {
    const found = await selectEntriesPart(client, templateId, after ?? -1);
    if (!found) return { items: [], next: null };
    const { part, position } = found;
    return {
      items: entriesOf(part).map(
        ({ id, values, links, files, attached, description }) => ({
          ...{ id, tableId: part.table },
          ...{ values: values ?? {}, links: links ?? {}, files: files ?? {} },
          ...{ attached: attached ?? [], description: description ?? "" },
        }),
      ),
      next: position,
    };
  });
}
