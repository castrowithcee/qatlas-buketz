import type { Actor } from "@/lib/auth/actor";
import {
  baseEntryPath,
  pagePath,
  projectPath,
  taskPath,
} from "@/lib/auth/routes";
import { withActingAccount } from "@/lib/db";
import { isCalendarDate } from "@/lib/fields/value";
import { clientHasPlacePermission } from "@/lib/permissions";
import { search } from "@/lib/search";
import { createBaseEntry, type WriteBaseEntryResult } from "./entries";
import type { BaseCondition } from "./entry-filter";
import { listBaseEntries } from "./entry-query";
import {
  getBaseField,
  listBaseFields,
  seesTable,
  type BaseField,
  type BaseFieldLink,
} from "./fields";
import { listBaseFieldOptions } from "./options";
import { MAX_CONDITION_VALUES } from "./rules";
import { UUID } from "./shared";

/**
 * What the window of a link field shows and offers: all that an entry is linked with, what else
 * can be chosen and whether a new entry can be made for it. What the account does not see at the
 * other end is only counted. The links themselves are written by entries.ts.
 */

export const MAX_LINK_CHOICES = 50;

export type LinkedTarget = {
  id: string;
  name: string | null;
  href: string | null;
};
export type LinkedTargets = {
  kind: BaseFieldLink["kind"];
  multiple: boolean;
  /** The table of the targets is not seen, so there is nothing to choose. */
  closed: boolean;
  /** All that are seen, in their order. */
  targets: LinkedTarget[];
  hidden: number;
};

export type LinkChoice = { id: string; name: string | null; hint?: string };
export type LinkChoices = {
  hits: LinkChoice[];
  more: boolean;
  /** Null where nothing can be created, such as for tasks. */
  create: { allowed: true } | { allowed: false; reason: string } | null;
};

async function linkField(
  actor: Actor,
  baseId: string,
  tableId: string,
  fieldId: string,
): Promise<(BaseField & { link: BaseFieldLink }) | null> {
  const field = await getBaseField(actor, baseId, tableId, fieldId);
  return field?.link ? { ...field, link: field.link } : null;
}

const mayEdit = (actor: Actor, baseId: string) =>
  withActingAccount(actor, (client) =>
    clientHasPlacePermission(client, "base", baseId, "project.edit"),
  );

/** All links of one field at one entry; null when the actor sees none of that. */
export async function readLinkedTargets(
  actor: Actor,
  baseId: string,
  tableId: string,
  entryId: string,
  fieldId: string,
): Promise<LinkedTargets | null> {
  if (!UUID.test(entryId)) return null;
  const field = await linkField(actor, baseId, tableId, fieldId);
  if (!field) return null;
  const { kind, multiple, target } = field.link;
  return withActingAccount(actor, async (client) => {
    if (!(await seesTable(client, baseId, tableId))) return null;
    const found = await client.query<{ workspaceId: string }>(
      `SELECT t.workspace_id AS "workspaceId" FROM base_entry e JOIN base_table t ON t.id = e.table_id
        WHERE e.table_id = $1 AND e.id = $2`,
      [tableId, entryId],
    );
    if (!found.rows[0]) return null;
    const { workspaceId } = found.rows[0];
    const { rows } = await client.query<{
      ids: string[];
      named: { id: string; name: string | number | null }[];
      hidden: number;
    }>(
      `SELECT targets AS ids, named, hidden
         FROM app.base_entry_links($1, ARRAY[$2::uuid], ARRAY[$3::uuid], 2147483647)`,
      [tableId, entryId, field.id],
    );
    const { named = [], hidden = 0 } = rows[0] ?? {};
    const ids = named.map(({ id }) => id);
    const addresses = new Map<string, string>();
    if (kind === "entry" && target) {
      for (const id of ids) {
        addresses.set(
          id,
          baseEntryPath(workspaceId, target.baseId, target.tableId, id),
        );
      }
    } else if (kind === "project") {
      for (const id of ids) addresses.set(id, projectPath(workspaceId, id));
    } else if (kind === "task") {
      const tasks = await client.query<{ id: string; projectId: string }>(
        `SELECT DISTINCT ON (task_id) task_id AS id, project_id AS "projectId" FROM task_project
          WHERE task_id = ANY ($1::uuid[]) AND grants
            AND project_id IN (SELECT app.places_with_permission('project.view'))
          ORDER BY task_id, project_id`,
        [ids],
      );
      for (const { id, projectId } of tasks.rows) {
        addresses.set(id, taskPath(workspaceId, projectId, id));
      }
    } else if (kind === "page") {
      const pages = await client.query<{
        id: string;
        kind: "project" | "teamspace" | "personal";
        placeId: string;
      }>(
        `SELECT p.id, pl.kind, pl.id AS "placeId" FROM page p JOIN place pl ON pl.id = p.place_id
          WHERE p.id = ANY ($1::uuid[])`,
        [ids],
      );
      for (const { id, kind, placeId } of pages.rows) {
        addresses.set(id, pagePath(workspaceId, { kind, id: placeId }, id));
      }
    }
    return {
      kind,
      multiple,
      closed: kind === "entry" && !target,
      targets: named.map(({ id, name }) => ({
        id,
        name: name === null ? null : String(name),
        href: addresses.get(id) ?? null,
      })),
      hidden,
    };
  });
}

/** What the name field of a table is asked for; null when nothing can match the text. */
async function nameCondition(
  actor: Actor,
  baseId: string,
  tableId: string,
  name: BaseField,
  text: string,
): Promise<BaseCondition | null> {
  const fieldId = name.id;
  if (name.type === "number") {
    const value = Number(text.replace(",", "."));
    return Number.isFinite(value)
      ? { fieldId, comparison: "eq", values: [value] }
      : null;
  }
  if (name.type === "date") {
    const [, day, month, year] =
      /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text) ?? [];
    const value = year
      ? `${year}-${month!.padStart(2, "0")}-${day!.padStart(2, "0")}`
      : text;
    return isCalendarDate(value)
      ? { fieldId, comparison: "eq", values: [value] }
      : null;
  }
  if (name.type === "single_select") {
    const options = await listBaseFieldOptions(
      actor,
      baseId,
      tableId,
      fieldId,
      { limit: 500, after: null },
    );
    const ids = (options?.items ?? [])
      .filter((one) => one.name.toLowerCase().includes(text.toLowerCase()))
      .map(({ id }) => id)
      .slice(0, MAX_CONDITION_VALUES);
    return ids.length > 0 ? { fieldId, comparison: "eq", values: ids } : null;
  }
  return { fieldId, comparison: "contains", values: [text] };
}

/** Why an entry cannot be made of a name alone, null when it can. */
async function cannotCreate(
  actor: Actor,
  baseId: string,
  fields: BaseField[],
): Promise<string | null> {
  if (!(await mayEdit(actor, baseId))) {
    return "Dir fehlt das Recht, in der Zieltabelle Einträge anzulegen.";
  }
  const [name, ...others] = fields;
  if (!name || !["text", "url", "email"].includes(name.type)) {
    return "Das erste Feld der Zieltabelle nimmt keinen Text.";
  }
  const required = others.filter(
    (field) => field.required && field.defaultValue === null,
  );
  return required.length > 0
    ? `In der Zieltabelle sind Pflichtfelder ohne Standardwert: ${required.map((field) => field.name).join(", ")}. Lege den Eintrag dort an.`
    : null;
}

async function targetFields(
  actor: Actor,
  { target }: BaseFieldLink,
): Promise<{ baseId: string; tableId: string; fields: BaseField[] } | null> {
  if (!target) return null;
  const page = await listBaseFields(actor, target.baseId, target.tableId, {
    limit: 500,
    after: null,
  });
  return page?.items[0]
    ? { baseId: target.baseId, tableId: target.tableId, fields: page.items }
    : null;
}

/**
 * What can be linked, filtered by name, for who may edit the base. Null when the field is not there
 * for the actor or its target is hidden.
 */
export async function searchLinkChoices(
  actor: Actor,
  baseId: string,
  tableId: string,
  fieldId: string,
  query: string,
): Promise<LinkChoices | null> {
  const field = await linkField(actor, baseId, tableId, fieldId);
  if (!field || !(await mayEdit(actor, baseId))) return null;
  const text = query.trim();
  const { kind } = field.link;
  if (kind !== "entry") {
    const workspaceId = await withActingAccount(actor, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        "SELECT workspace_id AS id FROM base_table WHERE id = $1",
        [tableId],
      );
      return rows[0]?.id;
    });
    if (!workspaceId) return null;
    const found = await search(actor, {
      text,
      filter: {
        workspace: [workspaceId],
        kind: [kind],
        titleOnly: true,
        shared: false,
      },
      limit: MAX_LINK_CHOICES,
      after: null,
      counts: false,
    });
    return {
      hits: found.items.map(({ id, title, place }) => ({
        id,
        name: title,
        ...(kind !== "project" && place && { hint: place.name }),
      })),
      more: found.next !== null,
      create: null,
    };
  }
  const to = await targetFields(actor, field.link);
  const found = to && (await findByName(actor, to, text));
  if (!found) return null;
  const reason = await cannotCreate(actor, to.baseId, to.fields);
  return {
    ...found,
    create: reason ? { allowed: false, reason } : { allowed: true },
  };
}

/** Entries of a table by the text in their name, for whoever sees the base. Null when the actor does not. */
export async function searchEntriesByName(
  actor: Actor,
  baseId: string,
  tableId: string,
  query: string,
): Promise<Pick<LinkChoices, "hits" | "more"> | null> {
  const page = await listBaseFields(actor, baseId, tableId, {
    limit: 1,
    after: null,
  });
  return page?.items[0]
    ? findByName(actor, { baseId, tableId, fields: page.items }, query.trim())
    : null;
}

async function findByName(
  actor: Actor,
  {
    baseId,
    tableId,
    fields,
  }: NonNullable<Awaited<ReturnType<typeof targetFields>>>,
  text: string,
): Promise<Pick<LinkChoices, "hits" | "more"> | null> {
  const name = fields[0]!;
  const read = (filter: BaseCondition[], limit: number) =>
    listBaseEntries(actor, baseId, tableId, {
      filter,
      fieldIds: [name.id],
      limit,
      after: null,
    });
  let condition: BaseCondition | null = null;
  if (text) {
    condition = await nameCondition(actor, baseId, tableId, name, text);
  }
  const page =
    text && !condition
      ? null
      : await read(condition ? [condition] : [], MAX_LINK_CHOICES);
  if (page && page.status !== "ok") return null;
  let hits: LinkChoice[] = (page?.items ?? []).map(({ id, name }) => ({
    id,
    name,
  }));
  // One of exactly this name can stand beyond the first hits.
  if (text && name.type === "text") {
    const exact = await read(
      [{ fieldId: name.id, comparison: "eq", values: [text] }],
      1,
    );
    const one = exact.status === "ok" ? exact.items[0] : undefined;
    if (one) {
      hits = [
        { id: one.id, name: one.name },
        ...hits.filter(({ id }) => id !== one.id),
      ].slice(0, MAX_LINK_CHOICES);
    }
  }
  return { hits, more: Boolean(page?.next) };
}

/**
 * A new entry with this name in the table that the field leads to; it still has to be linked. Null
 * where there is no such table for the actor, a text why it cannot be made of a name alone.
 */
export async function createLinkTarget(
  actor: Actor,
  baseId: string,
  tableId: string,
  fieldId: string,
  name: string,
): Promise<
  WriteBaseEntryResult | { status: "impossible"; reason: string } | null
> {
  const field = await linkField(actor, baseId, tableId, fieldId);
  if (!field || !(await mayEdit(actor, baseId))) return null;
  const to = await targetFields(actor, field.link);
  if (!to) return null;
  const reason = await cannotCreate(actor, to.baseId, to.fields);
  if (reason) return { status: "impossible", reason };
  return createBaseEntry(actor, to.baseId, to.tableId, {
    values: { [to.fields[0]!.id]: name.trim() },
  });
}

/**
 * Who has one of these targets, where the other side takes only one link: the first of them that
 * is linked, and the name of its holder as far as the actor sees it.
 */
export async function findLinkHolder(
  actor: Actor,
  baseId: string,
  tableId: string,
  fieldId: string,
  targetIds: string[],
): Promise<{ targetId: string; name: string | null } | null> {
  const field = await linkField(actor, baseId, tableId, fieldId);
  const target = field?.link.target;
  if (!target?.fieldId || !(await mayEdit(actor, baseId))) return null;
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      targetId: string;
      name: string | number | null;
    }>(
      `SELECT entry_id AS "targetId", named -> 0 -> 'name' AS name
         FROM app.base_entry_links($1, $2::uuid[], ARRAY[$3::uuid], 1) LIMIT 1`,
      [target.tableId, targetIds.filter((id) => UUID.test(id)), target.fieldId],
    );
    const held = rows[0];
    return held
      ? {
          targetId: held.targetId,
          name: held.name === null ? null : String(held.name),
        }
      : null;
  });
}
