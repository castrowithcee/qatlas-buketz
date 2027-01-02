import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  addLinked,
  comparedAs,
  ENTRY_COLUMNS,
  isMoment,
  loadShape,
  toEntry,
  withoutPending,
  type BaseEntry,
  type EntryField,
  type EntryRow,
  type EntryShape,
} from "@/lib/bases/entry";
import { finite, toChartParts, type DrawnParts } from "@/lib/bases/entry-chart";
import {
  checkFilter,
  filterConditions,
  invalidQuery,
  namedInvalid,
  type BaseFilter,
  type CheckedCondition,
  type CheckedFilter,
  type InvalidQuery,
} from "@/lib/bases/entry-filter";
import {
  loadFilter,
  readSummary,
  type BaseEntryCursor,
  type BaseEntryGroup,
  type BaseFieldSummary,
} from "@/lib/bases/entry-query";
import { addFormulas } from "@/lib/bases/formula-results";
import { MAX_GROUPS } from "@/lib/bases/rules";
import { UUID } from "@/lib/bases/shared";
import {
  baseViewOptionsSchema,
  chartQuery,
  filterFor,
  resolveBaseViewOptions,
} from "@/lib/bases/view-options";
import { withActingAccount } from "@/lib/db";
import { isBlockId } from "@/lib/pages/format/ids";
import type { SharedDownload } from "@/lib/shares/files";
import { getStorage } from "@/lib/storage";
import { loadDraft, type LoadedDraft } from "./draft";
import {
  drawnBlocks,
  isComparable,
  toAppValue,
  viewOf,
  type Names,
} from "./draft-shape";
import type {
  AppChart,
  AppEntriesQuery,
  AppEntry,
  AppEntryGroup,
  AppFile,
  AppValue,
  AppViewSummary,
} from "./entries";

/**
 * The entries that a page or block of the stored draft would show once published, read with the rights of whoever manages
 * the base. What app.app_source decides for a published version is decided here for the draft, and the same functions of
 * the base read the entries, so nothing comes out that the manager does not see in the base.
 */

/** Null without a block: the entries of a page of kind list, else those of the view in the block. */
export type DraftTarget = {
  workspaceId: string;
  appId: string;
  pageId: string;
  blockId: string | null;
};

type Source = {
  loaded: LoadedDraft;
  tableId: string;
  shape: EntryShape;
  /** Those whose values are told. */
  shown: string[];
  nameField: string | null;
  view: ReturnType<typeof viewOf>;
  /** All of them hold. */
  filters: CheckedFilter[];
};

/** As app.base_name_field: what can name an entry. */
const NAMING: readonly string[] = [
  "text",
  "long_text",
  "url",
  "email",
  "number",
  "date",
  "single_select",
];
const TEXTS: readonly string[] = ["text", "long_text", "url", "email"];

/** Whether the values that the condition names are all there and final, as app.app_filter_holds judges strictly. */
async function holds(
  client: PoolClient,
  filter: BaseFilter,
  fields: EntryField[],
): Promise<boolean> {
  const conditions = filterConditions(filter);
  if (conditions.length === 0) return true;
  const known = new Map(fields.map((field) => [field.id, field]));
  if (!conditions.every(({ fieldId }) => isComparable(known.get(fieldId)))) {
    return false;
  }
  const read = conditions.map(({ fieldId }) =>
    comparedAs(known.get(fieldId)!)!,
  );
  const { rows } = await client.query<{ waits: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM base_field f
        WHERE f.id = ANY ($1::uuid[]) AND (f.conversion_id IS NOT NULL OR f.type = 'formula'
          AND EXISTS (SELECT 1 FROM base_formula m WHERE m.field_id = f.id AND m.stored)
          AND app.base_pending_count(f.table_id) > 0)) AS waits`,
    [read.map(({ fieldId }) => fieldId)],
  );
  if (rows[0]!.waits) return false;
  const linked = conditions.flatMap(({ fieldId, values }) =>
    comparedAs(known.get(fieldId)!)!.type === "link"
      ? values.filter((value) => typeof value === "string")
      : [],
  );
  if (linked.length === 0) return true;
  const { rows: found } = await client.query<{ count: number }>(
    "SELECT count(*)::integer AS count FROM base_entry WHERE id = ANY ($1::uuid[])",
    [linked],
  );
  return found[0]!.count === new Set(linked).size;
}

/** The condition that leaves the own entries of the account, as app.app_own_entries finds them. */
async function ownCondition(
  client: PoolClient,
  { source }: LoadedDraft,
  own: string[],
  accountId: string,
): Promise<CheckedCondition> {
  const [first, second] = own as [string, string?];
  if (!second) return { field: first, op: "eq", values: [accountId] };
  const { rows } = await client.query<{ id: string }>(
    "SELECT e.id FROM app.base_entry_page($1, $2::jsonb) e",
    [
      source.links.get(first)!,
      JSON.stringify({
        filter: [{ field: second, op: "eq", values: [accountId] }],
        fields: [],
        limit: 2 ** 31 - 1,
      }),
    ],
  );
  return { field: first, op: "eq", values: rows.map(({ id }) => id) };
}

/** Null when the place shows no entries, whatever the reason. whole: with all that the blocks of a page tell. */
async function openSource(
  client: PoolClient,
  actor: Actor,
  { workspaceId, appId, pageId, blockId }: DraftTarget,
  whole: boolean,
): Promise<Source | null> {
  if (!isBlockId(pageId) || (blockId !== null && !isBlockId(blockId))) {
    return null;
  }
  const loaded = await loadDraft(client, actor, workspaceId, appId);
  if (!loaded) return null;
  const page = loaded.kept.app.pages.find(({ id }) => id === pageId);
  if (!page) return null;
  let view: Source["view"] = null;
  let block: (typeof page.blocks)[number] | undefined;
  let tableId: string;
  if (blockId === null) {
    if (page.kind !== "list") return null;
    tableId = page.tableId;
  } else {
    block = page.blocks.find(({ id }) => id === blockId);
    if (block?.type !== "view") return null;
    view = viewOf(loaded, block);
    if (!view) return null;
    tableId = view.tableId;
  }
  let own: string[] | undefined;
  if (block?.type === "view") own = block.own;
  else if (page.kind === "list") own = page.own;
  const shape = await loadShape(client, tableId);
  const [first] = shape.fields;
  if (!first) return null;
  const named =
    view !== null
      ? view.listed
      : [
          ...(page.kind === "list" ? [page.subtitleFieldId] : []),
          ...(whole
            ? drawnBlocks(loaded, page).flatMap((drawn) => drawn.named)
            : []),
        ];
  const known = new Map(shape.fields.map((field) => [field.id, field]));
  const shown = [...new Set(named)].filter(
    (id): id is string =>
      !!id && !!known.get(id) && known.get(id)!.type !== "button",
  );
  const nameField =
    NAMING.includes(first.type) && (view === null || shown.includes(first.id))
      ? first.id
      : null;
  const filters: CheckedFilter[] = [];
  if (view) {
    const table = loaded.source.tables.get(tableId)!;
    const narrowed = (block as { filter?: BaseFilter }).filter;
    const all = [
      view.filter,
      ...(narrowed
        ? [
            resolveBaseViewOptions(
              baseViewOptionsSchema.parse({ filter: narrowed }),
              table,
            ).options.filter,
          ]
        : []),
    ];
    for (const filter of all) {
      if (!(await holds(client, filter, shape.fields))) return null;
      const checked = checkFilter(
        filterFor(actor.accountId, filter, shape.fields),
        shape.fields,
        table.optionIds,
      );
      if (checked.status !== "ok") return null;
      filters.push(checked.filter);
    }
  }
  if (own) {
    filters.push([await ownCondition(client, loaded, own, actor.accountId)]);
  }
  return { loaded, tableId, shape, shown, nameField, view, filters };
}

/** Adds what a call asks for besides, only over shown fields. Null when there is no text to find q in. */
async function narrow(
  client: PoolClient,
  actor: Actor,
  { shape, shown, nameField, filters }: Source,
  { filter, q }: AppEntriesQuery,
): Promise<{ filters: unknown[] | null } | InvalidQuery> {
  const all: unknown[] = [...filters];
  if (filter) {
    const unknown = filterConditions(filter).find(
      ({ fieldId }) => !shown.includes(fieldId.toLowerCase()),
    );
    if (unknown) {
      return namedInvalid(
        "filter",
        unknown.fieldId,
        "Not a field that is shown here.",
      );
    }
    const checked = await loadFilter(
      client,
      shape.fields,
      filterFor(actor.accountId, filter, shape.fields),
    );
    if (checked.status !== "ok") return checked;
    all.push(checked.filter);
  }
  if (q?.trim()) {
    const texts = shape.fields.filter((field) => {
      const as = comparedAs(field);
      return (
        (shown.includes(field.id) || field.id === nameField) &&
        isComparable(field) &&
        !as!.list &&
        TEXTS.includes(as!.type)
      );
    });
    if (texts.length === 0) return { filters: null };
    all.push({
      match: "any",
      conditions: texts.map(({ id }) => ({
        field: id,
        op: "contains",
        values: [q],
      })),
    });
  }
  return { filters: all };
}

const NO_FILES = new Map<
  string,
  AppFile & { sha256: string; storageKey: string }
>();

/** The files of the base that everybody who sees it sees, and that the virus scan has not held back. */
async function selectFiles(
  client: PoolClient,
  baseId: string,
  ids: string[],
): Promise<typeof NO_FILES> {
  if (ids.length === 0) return NO_FILES;
  const { rows } = await client.query<
    AppFile & { sha256: string; storageKey: string }
  >(
    `SELECT f.id, v.name, v.content_type AS "contentType", v.size::double precision AS size, v.sha256,
            v.storage_key AS "storageKey"
       FROM file f
       JOIN file_version v ON v.file_id = f.id AND v.number = f.version AND v.scan_state IN ('clean', 'unscanned')
      WHERE f.id = ANY ($1::uuid[]) AND f.place_id = $2 AND f.only_for IS NULL AND f.deleted_at IS NULL`,
    [ids, baseId],
  );
  return new Map(rows.map((file) => [file.id, file]));
}

/** Ids of options and accounts as the names that they stand for. */
async function selectNames(
  client: PoolClient,
  fieldIds: string[],
  accountIds: string[],
): Promise<Names> {
  const { rows: options } = await client.query<{
    id: string;
    name: string;
    color: string;
    icon: string | null;
  }>(
    "SELECT id, name, color, icon FROM base_field_option WHERE field_id = ANY ($1::uuid[])",
    [fieldIds],
  );
  const { rows: accounts } = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM auth_user WHERE id = ANY ($1::uuid[])",
    [accountIds.filter((id) => UUID.test(id))],
  );
  return {
    options: new Map(
      options.map(({ icon, ...option }) => [
        option.id,
        { ...option, ...(icon && { icon }) },
      ]),
    ),
    accounts: new Map(accounts.map(({ id, name }) => [id, name])),
  };
}

const isPerson = (type: string) =>
  type === "person" || type === "created_by" || type === "updated_by";

/** The entries of the rows with the values of the shown fields, as an app tells them. */
async function toAppEntries(
  client: PoolClient,
  { loaded, tableId, shape, shown, nameField }: Source,
  rows: EntryRow[],
): Promise<AppEntry[]> {
  const wanted = new Set([...shown, ...(nameField ? [nameField] : [])]);
  const read: BaseEntry[] = await addFormulas(
    client,
    tableId,
    shape,
    await addLinked(
      client,
      tableId,
      shape,
      (await withoutPending(client, shape, rows)).map((row) =>
        toEntry(row, shape, wanted),
      ),
      wanted,
    ),
    wanted,
  );
  const fields = shape.fields.filter(({ id }) => shown.includes(id));
  const idsOf = (of: (field: EntryField) => boolean) =>
    read.flatMap((entry) =>
      fields
        .filter(of)
        .flatMap(({ id }) => entry.values[id] ?? [])
        .filter((value) => typeof value === "string"),
    );
  const files = await selectFiles(
    client,
    loaded.baseId,
    idsOf(({ type }) => type === "file"),
  );
  const names = await selectNames(
    client,
    fields.flatMap((field) => comparedAs(field)?.fieldId ?? []),
    idsOf((field) => isPerson(comparedAs(field)?.type ?? "")),
  );
  return read.map((entry) => {
    const values: AppEntry["values"] = {};
    for (const field of fields) {
      const { id, type, kept } = field;
      const raw = entry.values[id];
      let value: AppValue | AppValue[] | undefined;
      if (type === "link") {
        value = toAppValue(
          entry.links?.[id]?.targets.flatMap(({ name }) => name ?? []),
          "link",
          names,
        );
      } else if (type === "file") {
        const told = [raw ?? []].flat().flatMap((one) => {
          const file = files.get(one as string);
          if (!file) return [];
          const { id, name, contentType, size } = file;
          return [{ id, name, contentType, size }];
        });
        value = told.length > 0 ? told : undefined;
      } else if (type === "formula" && !kept) {
        // Calculated while reading, told as it comes out, as src/lib/apps/formulas.ts does.
        value = raw === null ? undefined : (raw as AppValue);
      } else {
        const as = comparedAs(field);
        if (as) value = toAppValue(raw, as.type, names);
      }
      if (value !== undefined) values[id] = value;
    }
    return {
      id: entry.id,
      name: nameField ? entry.name : null,
      values,
    };
  });
}

type Row = EntryRow & Pick<BaseEntryCursor, "keys" | "position">;

async function selectRows(
  client: PoolClient,
  { tableId, shape, shown, nameField }: Source,
  request: object,
): Promise<Row[]> {
  const { rows } = await client.query<Row>(
    `SELECT $1::uuid AS "tableId", ${ENTRY_COLUMNS}, e.sort_keys AS keys, e.sort_position AS position
       FROM app.base_entry_page($1, $2::jsonb) e`,
    [
      tableId,
      JSON.stringify({
        ...request,
        fields: [...new Set([...shown, nameField, shape.fields[0]!.id])].filter(
          Boolean,
        ),
      }),
    ],
  );
  return rows;
}

/** One page of the entries. The cursor is what app.base_entry_page tells of the place in the table. */
export function listDraftEntries(
  actor: Actor,
  target: DraftTarget,
  {
    limit,
    after,
    ...query
  }: AppEntriesQuery & { limit: number; after: BaseEntryCursor | null },
): Promise<
  | { status: "ok"; items: AppEntry[]; next: BaseEntryCursor | null }
  | { status: "not_found" }
  | InvalidQuery
> {
  return withActingAccount(actor, async (client) => {
    const source = await openSource(client, actor, target, false);
    if (!source || source.view?.presentation === "chart") {
      return { status: "not_found" };
    }
    const narrowed = await narrow(client, actor, source, query);
    if ("status" in narrowed) return narrowed;
    const sort = [];
    for (const by of query.sort ?? source.view?.options.sort ?? []) {
      const id = by.fieldId === "name" ? source.nameField : by.fieldId;
      const field = source.shape.fields.find((one) => one.id === id);
      const isShown =
        !!field && (by.fieldId === "name" || source.shown.includes(field.id));
      if (!isShown || !isComparable(field) || comparedAs(field)!.list) {
        return namedInvalid(
          "sort",
          by.fieldId,
          isShown
            ? "The entries cannot be sorted by this field."
            : "Not a field that is shown here.",
        );
      }
      sort.push({ field: id, direction: by.descending ? "desc" : "asc" });
    }
    if (after && after.keys.length !== sort.length) {
      return invalidQuery("cursor", "The cursor is not valid.");
    }
    const rows = narrowed.filters
      ? await selectRows(client, source, {
          filters: narrowed.filters,
          sort,
          limit: limit + 1,
          ...(after && { after }),
        })
      : [];
    const last = rows.slice(0, limit).at(-1);
    return {
      status: "ok",
      items: await toAppEntries(client, source, rows.slice(0, limit)),
      next:
        last && rows.length > limit
          ? { keys: last.keys, position: last.position, id: last.id }
          : null,
    };
  });
}

async function selectEntry(
  client: PoolClient,
  source: Source,
  entryId: string,
): Promise<AppEntry | null> {
  const rows = await selectRows(client, source, {
    filters: source.filters,
    entry: entryId.toLowerCase(),
    limit: 1,
  });
  return (await toAppEntries(client, source, rows))[0] ?? null;
}

/** One entry of a page of kind list with the values of all of its blocks. Null for every other id. */
export function getDraftEntry(
  actor: Actor,
  target: Omit<DraftTarget, "blockId">,
  entryId: string,
): Promise<AppEntry | null> {
  if (!UUID.test(entryId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const source = await openSource(
      client,
      actor,
      { ...target, blockId: null },
      true,
    );
    return source && selectEntry(client, source, entryId);
  });
}

const groupValue = (
  { value, name }: { value: unknown; name?: string | null },
  field: EntryField,
  names: Names,
): AppEntryGroup["value"] => {
  const { type } = comparedAs(field)!;
  if (value === null) return null;
  if (type === "link") return { name: name ?? null };
  // A period.
  if (isMoment(type)) return value as string;
  return (toAppValue(value, type, names) as AppValue | undefined) ?? null;
};

const groupNames = (client: PoolClient, pairs: [EntryField, unknown[]][]) =>
  selectNames(
    client,
    pairs.map(([field]) => comparedAs(field)!.fieldId),
    pairs.flatMap(([field, values]) =>
      isPerson(comparedAs(field)!.type)
        ? values.filter((value) => typeof value === "string")
        : [],
    ),
  );

/** How many entries the view in the block shows, and what it says of them in all and by group. */
export function summarizeDraftView(
  actor: Actor,
  target: DraftTarget & { blockId: string },
  query: Omit<AppEntriesQuery, "sort">,
): Promise<
  ({ status: "ok" } & AppViewSummary) | { status: "not_found" } | InvalidQuery
> {
  return withActingAccount(actor, async (client) => {
    const source = await openSource(client, actor, target, false);
    if (!source?.view || source.view.presentation === "chart") {
      return { status: "not_found" };
    }
    const narrowed = await narrow(client, actor, source, query);
    if ("status" in narrowed) return narrowed;
    const { summaries = {}, group } = source.view.options;
    const fieldOf = (id: string) =>
      source.shape.fields.find((field) => field.id === id)!;
    const summarized = Object.keys(summaries).map(fieldOf);
    let result = {
      count: 0,
      summary: {} as Record<string, BaseFieldSummary>,
      groups: [] as BaseEntryGroup[],
    };
    if (narrowed.filters) {
      const { rows } = await client.query<{ result: typeof result }>(
        "SELECT app.base_entry_summary($1, $2::jsonb) AS result",
        [
          source.tableId,
          JSON.stringify({
            filters: narrowed.filters,
            fields: summarized.map(({ id }) => id),
            ...(group && {
              group: {
                field: group.fieldId,
                interval: group.interval,
                direction: group.descending ? "desc" : "asc",
                limit: MAX_GROUPS + 1,
              },
            }),
          }),
        ],
      );
      result = rows[0]!.result;
    }
    const groups = result.groups.slice(0, MAX_GROUPS);
    // The database puts the empty value in front, so that the limit never cuts it off.
    if (groups[0]?.value === null) groups.push(groups.shift()!);
    const names = await groupNames(
      client,
      group ? [[fieldOf(group.fieldId), groups.map(({ value }) => value)]] : [],
    );
    const told = (summary: Record<string, BaseFieldSummary>) => {
      // Nothing was asked when there is no text to search in.
      const read = narrowed.filters ? readSummary(summary, summarized) : {};
      return Object.fromEntries(
        Object.entries(summaries).map(([id, kind]) => {
          if (kind === "count") return [id, read[id]?.filled ?? 0];
          const amount = read[id]?.[kind] ?? null;
          return [id, typeof amount === "number" ? finite(amount) : amount];
        }),
      );
    };
    return {
      status: "ok",
      count: result.count,
      summary: told(result.summary),
      groups: groups.map((one) => ({
        value: groupValue(one, fieldOf(group!.fieldId), names),
        count: one.count,
        summary: told(one.summary),
      })),
      moreGroups: result.groups.length > MAX_GROUPS,
    };
  });
}

/** What the chart in the block draws. */
export function readDraftChart(
  actor: Actor,
  target: DraftTarget & { blockId: string },
  query: Omit<AppEntriesQuery, "sort">,
): Promise<
  ({ status: "ok" } & AppChart) | { status: "not_found" } | InvalidQuery
> {
  return withActingAccount(actor, async (client) => {
    const source = await openSource(client, actor, target, false);
    if (source?.view?.presentation !== "chart") return { status: "not_found" };
    const narrowed = await narrow(client, actor, source, query);
    if ("status" in narrowed) return narrowed;
    const { chart, group: by = null } = source.view.options;
    const { value, groupBy } = chartQuery({ chart, group: by });
    const drawn = value.summary === "count" ? null : value.fieldId;
    const [group, second] = groupBy.map(
      ({ fieldId, interval, descending, most }) => ({
        field: fieldId,
        interval,
        direction: descending ? "desc" : "asc",
        most,
      }),
    );
    type Value = string | number | boolean;
    type Result = DrawnParts<Value> & {
      count: number;
      summary?: Record<string, BaseFieldSummary>;
    };
    let result: Result = { count: 0 };
    if (narrowed.filters) {
      const { rows } = await client.query<{ result: Result }>(
        "SELECT app.base_entry_chart($1, $2::jsonb) AS result",
        [
          source.tableId,
          JSON.stringify({
            filters: narrowed.filters,
            measure: value.summary,
            fields: drawn ? [drawn] : [],
            group,
            second,
          }),
        ],
      );
      result = rows[0]!.result;
    }
    const divided = [group, second].map((by) =>
      by ? source.shape.fields.find(({ id }) => id === by.field)! : null,
    );
    const names = await groupNames(
      client,
      [result.group, result.second].flatMap((parts, n) =>
        divided[n]
          ? [
              [divided[n], (parts ?? []).map((part) => part.value)] as [
                EntryField,
                unknown[],
              ],
            ]
          : [],
      ),
    );
    const told = (parts: Result["group"], field: EntryField | null) =>
      parts &&
      field &&
      parts.map(({ value = null, name, ...part }) => ({
        ...part,
        ...(!part.combined && {
          value: groupValue({ value, name }, field, names),
        }),
      }));
    type Parts = DrawnParts<AppValue | { name: string | null }>["group"];
    const isCount = value.summary === "count";
    const amount = isCount
      ? result.count
      : ((result.summary?.[drawn!]?.[value.summary as "sum" | "average"] ??
          null) as number | null);
    return {
      status: "ok",
      count: result.count,
      amount: finite(amount),
      ...toChartParts<AppValue | { name: string | null }>(
        {
          cells: result.cells,
          group: told(result.group, divided[0]!) as Parts,
          second: told(result.second, divided[1]!) as Parts,
        },
        isCount,
      ),
    };
  });
}

/** The content of a file that a shown field of a shown entry has. Null for all else. */
export async function getDraftFile(
  actor: Actor,
  target: DraftTarget,
  entryId: string,
  fileId: string,
): Promise<SharedDownload | null> {
  if (!UUID.test(entryId) || !UUID.test(fileId)) return null;
  const file = await withActingAccount(actor, async (client) => {
    const source = await openSource(client, actor, target, true);
    if (!source || source.view?.presentation === "chart") return null;
    const entry = await selectEntry(client, source, entryId);
    const isShown = Object.values(entry?.values ?? {})
      .flat()
      .some(
        (value) =>
          typeof value === "object" &&
          "contentType" in value &&
          value.id === fileId.toLowerCase(),
      );
    if (!isShown) return null;
    const files = await selectFiles(client, source.loaded.baseId, [fileId]);
    return files.get(fileId.toLowerCase()) ?? null;
  });
  if (!file) return null;
  const { name, contentType, size, sha256, storageKey } = file;
  return {
    name,
    contentType,
    size,
    sha256,
    open: (range) => getStorage().read(storageKey, range),
  };
}
