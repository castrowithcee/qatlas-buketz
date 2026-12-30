import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  listBaseEntries,
  type BaseEntry,
  type BaseEntryCursor,
} from "@/lib/bases";
import { selectEntryFiles } from "@/lib/bases/entry";
import {
  hasOptions,
  type BaseFieldType,
  type FieldValue,
} from "@/lib/fields/value";
import type { GatherRefusal } from "./gather";
import type { EntriesPart, PartBaseField, PartEntry } from "./parts";
import { TEMPLATE_ENTRIES_MAX_BYTES, TEMPLATE_MAX_ENTRIES } from "./rules";

/**
 * Reads the entries of a base as the actor sees them now, for a template with them. People, days, comments, history and
 * who made or changed them stay out, and so does what is calculated. What the actor does not see is missing without a
 * word. Files and the descriptions still have the ids of the originals, see relink.ts.
 */

/** The types whose values come along. */
const TAKEN: readonly BaseFieldType[] = [
  ...(["text", "long_text", "url", "email", "number", "checkbox"] as const),
  ...(["single_select", "multi_select", "link", "file"] as const),
];
/** Long descriptions of more entries at once would fill the memory. */
const PAGE = 200;
/** What a part holds at most. The base is written by them as well. */
const PART = { entries: 500, bytes: 256 * 1024 };

type Table = { id: string; fields: PartBaseField[] };

/**
 * The fields whose values an entry keeps. Of a link between two tables of the base that is the end with several links,
 * because that one knows their order.
 */
export function takenFields(
  tables: Table[],
  gone: ReadonlySet<string>,
): Set<string> {
  const fields = tables.flatMap((table) => table.fields);
  const byId = new Map(fields.map((field) => [field.id, field]));
  const taken = new Set<string>();
  for (const { id, type, link } of fields) {
    if (gone.has(id) || !TAKEN.includes(type)) continue;
    const other = link?.otherId ? byId.get(link.otherId) : undefined;
    if (other?.link) {
      if (taken.has(other.id)) continue;
      if (!link!.multiple && other.link.multiple && !gone.has(other.id)) {
        continue;
      }
    }
    taken.add(id);
  }
  return taken;
}

/**
 * The entries of the tables in parts below the base. ids: those in the template by those of the originals, which has
 * tables, fields and options and gets the entries.
 */
export async function gatherEntries(
  client: PoolClient,
  actor: Actor,
  baseId: string,
  tables: Table[],
  gone: ReadonlySet<string>,
  ids: Map<string, string>,
): Promise<{ status: "ok"; parts: EntriesPart[] } | GatherRefusal> {
  const { rows } = await client.query<{ most: number }>(
    "SELECT COALESCE(max(app.base_entry_count(id)), 0) AS most FROM base_table WHERE base_id = $1",
    [baseId],
  );
  if (rows[0]!.most > TEMPLATE_MAX_ENTRIES) {
    return { status: "too_many_entries" };
  }
  const own = new Set(tables.map(({ id }) => id));
  const taken = takenFields(tables, gone);
  /** Also of one that is still to come, because entries link to each other in circles. */
  const idOf = (entry: string) => {
    const id = ids.get(entry) ?? randomUUID();
    ids.set(entry, id);
    return id;
  };
  const parts: EntriesPart[] = [];
  let bytes = 0;
  for (const table of tables) {
    const fields = table.fields.filter(({ id }) => taken.has(id));
    let texts: string[] = [];
    let size = 0;
    const endPart = () => {
      if (texts.length === 0) return;
      parts.push({
        ...{ kind: "base_entries", id: randomUUID(), parentId: baseId },
        ...{ title: "", symbol: null, table: ids.get(table.id)! },
        ...{ count: texts.length, entries: `[${texts.join(",")}]` },
      });
      texts = [];
      size = 0;
    };
    let count = 0;
    let after: BaseEntryCursor | null = null;
    do {
      const page = await listBaseEntries(actor, baseId, table.id, {
        ...{ limit: PAGE, after, descriptions: true },
        fieldIds: fields.map(({ id }) => id),
      });
      if (page.status !== "ok") return { status: "not_found" };
      const { items, next } = page;
      count += items.length;
      // Others may have added some since they were counted.
      if (count > TEMPLATE_MAX_ENTRIES) return { status: "too_many_entries" };
      const attached = new Map(
        (
          await selectEntryFiles(
            client,
            table.id,
            items.map(({ id }) => id),
            null,
          )
        ).map(({ entryId, files }) => [entryId, files.map(({ id }) => id)]),
      );
      for (const item of items) {
        const entry: PartEntry = {
          id: idOf(item.id),
          ...valuesOf(item, fields, own, ids, idOf),
          ...(attached.get(item.id)?.length && {
            attached: attached.get(item.id),
          }),
          ...(item.description && { description: item.description }),
        };
        const text = JSON.stringify(entry);
        const length = Buffer.byteLength(text);
        bytes += length;
        if (bytes > TEMPLATE_ENTRIES_MAX_BYTES) {
          return { status: "entries_too_large" };
        }
        if (texts.length >= PART.entries || size + length > PART.bytes) {
          endPart();
        }
        texts.push(text);
        size += length;
      }
      after = next;
    } while (after);
    endPart();
  }
  return { status: "ok", parts };
}

/** The values with the ids of the template, each kind of them apart. */
function valuesOf(
  entry: BaseEntry,
  fields: PartBaseField[],
  own: ReadonlySet<string>,
  ids: ReadonlyMap<string, string>,
  idOf: (entry: string) => string,
): Pick<PartEntry, "values" | "links" | "files"> {
  const values: PartEntry["values"] = {};
  const links: PartEntry["links"] = {};
  const files: PartEntry["files"] = {};
  for (const { id: field, type, link } of fields) {
    const value = entry.values[field] as FieldValue | undefined;
    if (value === undefined || value === null) continue;
    const id = ids.get(field)!;
    if (type === "link") {
      const isOwn = !!link!.tableId && own.has(link!.tableId);
      links[id] = isOwn ? (value as string[]).map(idOf) : (value as string[]);
    } else if (type === "file") files[id] = value as string[];
    else if (!hasOptions(type)) values[id] = value;
    else {
      const chosen = [value].flat().flatMap((it) => ids.get(String(it)) ?? []);
      if (chosen.length === 0) continue;
      values[id] = type === "multi_select" ? chosen : chosen[0]!;
    }
  }
  return {
    ...(Object.keys(values).length > 0 && { values }),
    ...(Object.keys(links).length > 0 && { links }),
    ...(Object.keys(files).length > 0 && { files }),
  };
}
