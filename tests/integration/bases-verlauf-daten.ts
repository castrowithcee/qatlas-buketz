import { randomUUID } from "node:crypto";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBaseEntry,
  listBaseEntryHistory,
  listBaseHistory,
  listBaseHistoryChanges,
  type BaseHistoryChange,
  type BaseHistoryFilter,
  type BaseHistoryLine,
} from "@/lib/bases";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  actor,
  admin,
  got,
  ids,
  newBase,
  newTable,
  readEntry,
  setUp,
  type Table,
} from "./bases-papierkorb-daten";

// What the tests of the history of bases share, on top of the accounts of those of the trash.

export const editor = actor("editor");
/** Two tokens of the editor, and one of the later admin. */
export const tokens = {
  stock: randomUUID(),
  prices: randomUUID(),
  boss: randomUUID(),
};
export const agent = (name: "stock" | "prices"): Actor => ({
  ...editor,
  tokenId: tokens[name],
});
export const PAGE = { limit: 100, after: null };

export function setUpHistory(): void {
  setUp();
  const rows = Object.entries(tokens).map(([name, id]) => {
    const { hash, displayPrefix } = createApiTokenValue();
    return `('${id}', '${name === "boss" ? ids.half : ids.editor}', 'Agent ${name}', '${hash}', '${displayPrefix}')`;
  });
  admin(
    `INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES ${rows.join(",")};`,
  );
}

export const place = async (name: string) =>
  newTable(
    await newBase(name, { editor: "editor", reader: "viewer" }),
    "Waren",
  );
export const lines = async (
  base: string,
  filter: BaseHistoryFilter = {},
  who = editor,
) => got(await listBaseHistory(who, base, { ...filter, ...PAGE }), "ok").items;
export const changesOn = async (
  base: string,
  line: Pick<BaseHistoryLine, "id">,
  who = editor,
) => got(await listBaseHistoryChanges(who, base, line.id, PAGE), "ok").items;
export const historyOf = async (
  { base, id }: Table,
  entryId: string,
  who = editor,
) =>
  got(
    await listBaseEntryHistory(
      who,
      { baseId: base, tableId: id, entryId },
      PAGE,
    ),
    "ok",
  ).items;
/** Changes values as they are now. */
export async function set(
  who: Actor,
  table: Table,
  entry: string,
  values: Record<string, unknown>,
) {
  const { version } = await readEntry(table, entry);
  return got(
    await changeBaseEntry(who, table.base, table.id, entry, {
      version,
      values,
    }),
    "changed",
  ).entry;
}
/** By field [before, after], for lists the ids that went and those that came with how many are not told. */
export const valuesOf = ({ changes }: BaseHistoryChange) =>
  Object.fromEntries(
    changes.map((one) => [
      one.field.id,
      "added" in one
        ? [one.removed, one.added].map(({ items, hidden, unavailable }) => [
            ...items.map(({ id }) => id),
            ...Array<string>(hidden).fill("hidden"),
            ...Array<string>(unavailable).fill("unavailable"),
          ])
        : [one.before?.value ?? null, one.after?.value ?? null],
    ]),
  );
