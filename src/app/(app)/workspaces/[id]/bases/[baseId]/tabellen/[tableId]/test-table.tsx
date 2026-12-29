import { DisplayContext } from "@/app/_ui/display-context";
import type { DisplayOptions } from "@/app/_ui/display-options";
import type { BaseChart, BaseEntry, BasePerson } from "@/lib/bases";
import {
  baseViewOptionsSchema,
  type BaseViewOptions,
} from "@/lib/bases/view-options";
import type { BaseFieldType } from "@/lib/fields/value";
import { EntryTable } from "./entry-table";
import { firstPages, windowOf } from "./lines";
import { readRequest, type EntriesAnswer, type Stand } from "./request";
import type { EntryField } from "./types";
import type { EntryParts } from "./use-entry-parts";
import {
  entryDisplay,
  fitted,
  shownDisplay,
  type PagePresentation,
} from "./view-options";

/** For tests alone: the page of a table with the route that it asks, both from memory. */

/** What the route answers from. */
export const held: {
  entries: BaseEntry[];
  groups: Stand["groups"];
  within: (entry: BaseEntry, value: unknown) => boolean;
  summary?: EntriesAnswer["summary"];
  /** Of a view that is one. The entries behind a part are those `within` has in it. */
  chart?: BaseChart;
  pendingEntries?: number;
  /** The versions of those in the trash that may be restored, by id. */
  trash: Record<string, number>;
  /** The files and comments of entries, by id. None for the others. */
  parts: Record<string, EntryParts>;
  /** The addresses the page has asked for. */
  asked: string[];
} = {
  entries: [],
  groups: null,
  within: () => true,
  trash: {},
  parts: {},
  asked: [],
};
const standOf = (): Stand => ({
  count: held.entries.length,
  groups:
    held.groups?.map((group) => ({
      ...group,
      count: held.entries.filter((one) => held.within(one, group.value)).length,
    })) ?? null,
  moreGroups: false,
  pendingEntries: held.pendingEntries,
});
type Window = { offset: number; limit: number; value?: unknown };
const windowed = ({ offset, limit, value }: Window) =>
  held.entries
    .filter((entry) => value === undefined || held.within(entry, value))
    .slice(offset, offset + limit);
export function resetHeld() {
  held.groups = null;
  held.within = () => true;
  held.summary = undefined;
  held.chart = undefined;
  held.pendingEntries = undefined;
  held.trash = {};
  held.parts = {};
  held.asked = [];
}
const noParts: EntryParts = {
  files: { files: [], hidden: 0, unavailable: 0 },
  comments: { items: [], next: null },
};
/** In place of fetch. */
export async function answerFetch(address: string) {
  held.asked.push(address);
  const [, entry] = /\/eintraege\/([^/?]+)/.exec(address) ?? [];
  if (entry) {
    return held.entries.some(({ id }) => id === entry)
      ? Response.json(held.parts[entry] ?? noParts)
      : Response.json({ error: "not_found" }, { status: 404 });
  }
  const params = new URLSearchParams(address.split("?")[1]);
  const { windows, stand, summary, entryId, offset, chart, part } =
    readRequest(params)!;
  const behind = held.entries.filter(
    (one) => !part?.group || held.within(one, part.group),
  );
  const at = held.entries.findIndex(({ id }) => id === entryId);
  const version = held.trash[entryId ?? ""];
  const answer: EntriesAnswer = {
    windows: part
      ? windows.map(({ offset, limit }) => behind.slice(offset, offset + limit))
      : windows.map(windowed),
    ...(stand && {
      stand: part ? { ...standOf(), count: behind.length } : standOf(),
    }),
    ...(chart && { chart: held.chart }),
    ...(summary && { summary: held.summary }),
    ...(entryId && {
      entry: held.entries[at] ?? null,
      trash: version === undefined ? null : { version },
    }),
    // Without groups.
    ...(offset && { offset: at < 0 ? null : { offset: at } }),
    people: [],
  };
  return Response.json(answer);
}

const options = [
  { id: "a", name: "A", color: "red", active: true },
  { id: "b", name: "B", color: "blue", active: true },
  { id: "old", name: "Alt", color: "gray", active: false },
] as EntryField["options"];
export const fieldOf = (
  type: BaseFieldType,
  more: Partial<EntryField> = {},
): EntryField => ({
  id: type,
  name: `F-${type}`,
  description: "",
  type,
  format: null,
  options: type.includes("select") ? options : [],
  required: false,
  defaultValue: null,
  reads: null,
  ...more,
});
export const first = fieldOf("text", { id: "name", name: "Name" });
export const entryOf = (
  id: string,
  values: BaseEntry["values"] = {},
  more: Partial<BaseEntry> = {},
): BaseEntry => ({
  id,
  tableId: "t",
  name: null,
  values: { name: `Titel ${id}`, ...values },
  description: "",
  descriptionRevision: 0,
  version: 1,
  ...more,
});
const people: BasePerson[] = [
  { id: "me", name: "Anna", member: true },
  { id: "former", name: "Früher", member: false },
];
const place = { accountId: "me", workspaceId: "w", baseId: "b", tableId: "t" };
/** The page as the server renders it with these entries, which the route then answers with as well. */
export const table = (
  others: EntryField[],
  entries: BaseEntry[],
  {
    canEdit = true,
    canComment = canEdit,
    options,
    presentation,
    onChange = () => {},
    entry,
    withoutAccount,
  }: {
    canEdit?: boolean;
    canComment?: boolean;
    options?: Partial<BaseViewOptions>;
    presentation?: PagePresentation;
    /** Takes what the page chooses for the bar. */
    onChange?: (next: DisplayOptions) => void;
    /** The one that the address names, null when there is none. */
    entry?: BaseEntry | null;
    withoutAccount?: { hasSome: boolean; isOnly: boolean };
  } = {},
) => {
  held.entries = entries;
  const fields = [first, ...others];
  const all = fitted(
    { ...baseViewOptionsSchema.parse({}), ...options },
    fields,
    presentation === "chart" ? presentation : "table",
  );
  const stand = standOf();
  const byLane = presentation === "board";
  const shown: DisplayOptions = shownDisplay(
    { options: all, presentation },
    fields,
  );
  return (
    <DisplayContext
      value={{
        choices: entryDisplay(fields, people, place.baseId, shown),
        options: shown,
        onChange,
      }}
    >
      <EntryTable
        place={place}
        canEdit={canEdit}
        canComment={canComment}
        fields={fields}
        first={{
          stand,
          windows:
            presentation === "chart"
              ? []
              : firstPages(stand, byLane).map(windowOf).map(windowed),
          ...(presentation === "chart" && { chart: held.chart }),
          byLane,
          people,
          entry,
        }}
        options={all}
        maxBytes={1_000_000}
        tableName="Geräte"
        withoutAccount={withoutAccount}
      />
    </DisplayContext>
  );
};
