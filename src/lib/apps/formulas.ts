import type { PoolClient } from "pg";
import { calculateInTime } from "@/lib/bases/formula-live";
import type { PlannedField } from "@/lib/bases/formula-plan";
import {
  MAX_BYTES,
  uuids,
  TooSlow,
  type AskedNeed,
  type FoundLinks,
  type FoundValues,
  type SourceReads,
} from "@/lib/bases/formula-sources";
import type { AppEntry, AppPlace } from "./entries";
import { readApp } from "./seen-as";

/**
 * Formulas that nothing keeps, for whoever uses an app. The database decides which of them the app shows and gives
 * what they read, see app.app_formulas. That stays here: nothing but a result is told, neither why there is none nor
 * what it was made from.
 */

type Reads = {
  tableId: string;
  timeZone: string;
  fields: PlannedField[];
  names: Record<string, string | null>;
};

type Names = {
  options: Record<string, string>;
  accounts: Record<string, string>;
};
type Found =
  | { need: number; entry: FoundValues }
  | {
      need: number;
      field: string;
      link: Omit<FoundLinks, "entryId"> & { entry_id: string };
    }
  | Names;

/** Everything comes with the first question, for all ways at once. */
function readsOf(
  client: PoolClient,
  { appId, pageId, blockId }: AppPlace,
  entryIds: string[],
  personId: string | undefined,
): SourceReads {
  let known: Names | null = null;
  const values = new Map<string, FoundValues[]>();
  const links = new Map<string, FoundLinks[]>();
  const keyOf = ({ via }: AskedNeed, fieldId = "") =>
    `${via.join()} ${fieldId}`;
  const add = <T>(map: Map<string, T[]>, key: string, value: T) => {
    const found = map.get(key);
    if (found) found.push(value);
    else map.set(key, [value]);
  };
  return {
    async start(needs) {
      const { call, values: given } = readApp(
        "app.app_formula_sources",
        ["$1", "$2", "$3", "$4::uuid[]", "$5::jsonb", "$6"],
        [
          appId,
          pageId,
          blockId,
          uuids(entryIds),
          JSON.stringify(needs),
          MAX_BYTES,
        ],
        personId,
      );
      const { rows } = await client.query<{ found: Found }>(
        `SELECT s.found FROM ${call} s (found)`,
        given,
      );
      for (const { found } of rows) {
        if ("options" in found) known = found;
        else if ("entry" in found)
          add(values, keyOf(needs[found.need]!), found.entry);
        else {
          const { entry_id: entryId, ...link } = found.link;
          add(links, keyOf(needs[found.need]!, found.field), {
            entryId,
            ...link,
          });
        }
      }
      // Another version since the formulas were asked for: without the rest there would be wrong results.
      if (!known) throw new TooSlow();
    },
    values: async (_tableId, need) => values.get(keyOf(need)) ?? [],
    links: async (_tableId, need, fieldId) =>
      links.get(keyOf(need, fieldId)) ?? [],
    // Whoever only has the app gets these when the worker has kept them.
    waiting: async () => [],
    options: async () => known?.options ?? {},
    accounts: async () => known?.accounts ?? {},
  };
}

/** Adds what these shown formulas come to. One without a result is missing, whatever the reason. */
export async function addFormulas(
  client: PoolClient,
  place: AppPlace,
  fieldIds: string[],
  entries: AppEntry[],
  personId: string | undefined,
): Promise<AppEntry[]> {
  if (fieldIds.length === 0 || entries.length === 0) return entries;
  const { call, values } = readApp(
    "app.app_formulas",
    ["$1", "$2", "$3"],
    [place.appId, place.pageId, place.blockId],
    personId,
  );
  const { rows } = await client.query<{ reads: Reads | null }>(
    `SELECT ${call} AS reads`,
    values,
  );
  const { reads } = rows[0]!;
  // Taken away since.
  if (!reads) return entries;
  const ids = entries.map(({ id }) => id);
  const results = await calculateInTime({
    ...reads,
    reads: readsOf(client, place, ids, personId),
    wanted: fieldIds,
    roots: { ids },
    now: new Date(),
  });
  return entries.map((entry) => {
    const values = results.get(entry.id)?.values ?? {};
    const told = fieldIds.flatMap((id) =>
      values[id] === undefined ? [] : [[id, values[id]]],
    );
    return {
      ...entry,
      values: { ...entry.values, ...Object.fromEntries(told) },
    };
  });
}
