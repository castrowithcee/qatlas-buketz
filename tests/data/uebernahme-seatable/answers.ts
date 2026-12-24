import { readFileSync } from "node:fs";
import type { SeaTable } from "./convert";

const read = (path: string) =>
  JSON.parse(
    readFileSync(new URL(`seatable/${path}`, import.meta.url), "utf8"),
  );

/** The invented answers of one base, asked as the guide asks SeaTable. */
export const seaTable = (): SeaTable => ({
  token: read("token.json"),
  metadata: read("metadata.json").metadata,
  users: read("related-users.json"),
  rows: (table, start) => read(`rows/${table._id}-${start}.json`).rows,
  count: (table) =>
    Object.values<number>(read(`sql/${table._id}.json`).results[0])[0]!,
  links: (table, key, rows) => {
    const all = read(`query-links/${table._id}-${key}.json`);
    return Object.fromEntries(
      rows.map(({ row_id, offset, limit }) => [
        row_id,
        (all[row_id] ?? []).slice(offset, offset + limit),
      ]),
    );
  },
});
