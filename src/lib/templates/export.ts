import type { Actor } from "@/lib/auth/actor";
import { appStateOf, viewOf, writeExcalidraw } from "@/lib/boards/format";
import { withActingAccount } from "@/lib/db";
import { withTemplateFiles } from "@/lib/files/in-template";
import type { FieldValues } from "@/lib/fields/values";
import type { Target } from "@/lib/pages/collab";
import {
  readTemplatePageForExport,
  type ExportedContent,
} from "@/lib/pages/export";
import { PRIVATE_PLACES } from "@/lib/places/private";
import type { ExportedSymbol } from "@/lib/symbols/export";
import type { ActorAccount } from "@/lib/tasks/sql";
import type { BaseContent, PlaceContent, TaskPart } from "./parts";
import { selectStored, selectTemplate } from "./read";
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
  /** Of a project or teamspace what belongs to it itself, null of any other. */
  place: (PlaceContent & Shown) | null;
  /** Of a base its structure, null of any other. */
  base: (BaseContent & Shown) | null;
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
    const stored = await selectStored(client, id);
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
    return { template, stored, placeId, files: files.rows };
  });
  if (!found) return { items: [], next: null };
  const { template, stored, placeId, files } = found;
  const own: Target[] = [
    ...(stored.parts ?? []).map(({ kind, id }) => ({ kind, id })),
    ...files.map(({ id }) => ({ kind: "file" as const, id })),
  ];
  const parts: ExportedPart[] = [];
  const tasks: ExportedTemplate["tasks"] = [];
  let place: ExportedTemplate["place"] = null;
  let base: ExportedTemplate["base"] = null;
  for (const part of stored.parts ?? []) {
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
      base = { title, symbol, ...part.base };
      continue;
    }
    if (part.kind !== "page" && part.kind !== "board") {
      place = { title, symbol, ...part.place };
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
  const { createdBy, createdByAgent, leavesOut } = template;
  return {
    items: [
      {
        ...{ id, kind, name, description, createdAt, savedAt },
        ...{ createdBy, createdByAgent, parts, files },
        ...{ leavesOut, place, base, tasks },
        partsUnreadable: stored.parts === null,
      },
    ],
    next: id,
  };
}
