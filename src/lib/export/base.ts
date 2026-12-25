import {
  getBaseAppDraft,
  getBaseAppVersion,
  listBaseApps,
  listBaseAppVersions,
  openBaseApp,
  type BaseApp,
} from "@/lib/apps";
import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { listBaseAutomations, type BaseAutomation } from "@/lib/automations";
import {
  countBaseTrash,
  findSeenTargets,
  getBaseExportHead,
  listBaseCommentsForExport,
  listBaseEntriesForExport,
  listBaseEntryIdsForExport,
  listBaseFieldOptions,
  listBaseFields,
  listBaseTables,
  listBaseViews,
  namePeopleForExport,
  nameTablesForExport,
  type BaseFieldCursor,
  type BaseFieldOptionCursor,
  type BaseTable,
  type BaseTableCursor,
  type BaseTrashCounts,
  type BaseViewCursor,
  type ExportedEntryCursor,
  type ExportTarget,
} from "@/lib/bases";
import { startReading, type FormulaReading } from "@/lib/bases/formula-live";
import type { EntryCursor } from "@/lib/db/entries";
import { hasOptions } from "@/lib/fields/value";
import { getFilesForArchive } from "@/lib/files";
import { BASE_FORMAT, BASE_FORMAT_VERSION } from "@/lib/import/bases/format";
import { readHeldEverywhere } from "@/lib/permissions";
import { listBaseWebhooks, type BaseWebhook } from "@/lib/webhooks";
import {
  fileEntries,
  pathInArchive,
  type FileVersion,
  type MissingFile,
} from "./archive";
import {
  accountsIn,
  csvHeader,
  csvRow,
  exportedEntry,
  exportedField,
  toColumn,
  type Column,
} from "./base-format";
import {
  conditionKind,
  conditionTargets,
  hideInConditions,
  hideInText,
  textTargets,
  type ConditionKind,
} from "./base-targets";
import {
  heldDelivery,
  type HeldContext,
  type HeldDelivery,
} from "./held-delivery";
import { allPages, blocks, gathered, jsonText, StreamedList } from "./json";
import { safeBaseName, uniqueNames } from "./names";
import { exportedSymbol } from "./workspace-lists";
import { zip, type ZipEntry } from "./zip";

/**
 * The export of a base: its document in the format of src/lib/import/bases/format.ts, a CSV per table and the contents of
 * the files that its entries name. Everything is read page by page through the operations of the areas that own the data,
 * whose access checks apply. The document and the CSV files need the snapshot, the contents do not.
 */

const PAGE = 100;
const ENTRY_PAGE = 500;
const ID_PAGE = 1000;

export type BaseHead = {
  id: string;
  name: string;
  /** What the document says before its lists. */
  document: object;
  /** Null for whoever may not know whether there are any. */
  automations: BaseAutomation[] | null;
  webhooks: BaseWebhook[] | null;
  seesHistory: boolean;
  asOf: Date;
};

/** Null when the base does not exist for the actor. Rules and webhooks are few, so they are read at once. */
export async function readBaseHead(
  actor: Actor,
  baseId: string,
): Promise<BaseHead | null> {
  const head = await getBaseExportHead(actor, baseId);
  if (!head) return null;
  const { base, exportedBy, asOf, seesHistory } = head;
  const automations = await listBaseAutomations(actor, base.id);
  const webhooks = await listBaseWebhooks(actor, base.id);
  const trash: BaseTrashCounts | null = await countBaseTrash(actor, base.id);
  return {
    id: base.id,
    name: base.name,
    seesHistory,
    asOf,
    automations: automations.status === "ok" ? automations.items : null,
    webhooks: webhooks.status === "ok" ? webhooks.items : null,
    document: {
      format: BASE_FORMAT,
      formatVersion: BASE_FORMAT_VERSION,
      exportedAt: asOf,
      exportedBy,
      source: `buketz:${base.id}`,
      base: { ...base, symbol: await exportedSymbol(actor, base.id) },
      notIncluded: {
        parts: [
          "trash",
          "history",
          "earlier_file_versions",
          "automation_runs",
          "webhook_deliveries",
        ],
        trash,
      },
    },
  };
}

export type BaseExportContext = {
  actor: Actor;
  /**
   * Throws unless the actor still has access to all of the places. Awaited before what belongs to the base is
   * written: the snapshot itself never notices that a right has ended.
   */
  enterPlaces: (placeIds: string[]) => Promise<void>;
  /** Learns of every file that the document names with the path of its content. */
  onFile?: (file: FileVersion) => void;
};

/** What the lists of one base have in common. */
type Reading = BaseExportContext & {
  head: BaseHead;
  /** Of the accounts named so far. As many as there are at most, however large the base is. */
  people: Map<string, string>;
  formulas: FormulaReading;
};
const startBase = (head: BaseHead, context: BaseExportContext): Reading => ({
  ...context,
  head,
  people: new Map(),
  formulas: startReading([], head.asOf),
});

/** What the lists of the document leave for the ones behind them. */
type Collected = {
  /** Accounts that entries name. */
  named: Set<string>;
  /** Accounts in views, rules and defaults. */
  mentioned: Set<string>;
  /** Names by id. Few bytes each: entries may name many files. */
  files: Map<string, string>;
  /** Of the fields whose conditions can name something hidden, by id. */
  conditions: Map<string, ConditionKind>;
};

const tablesOf = ({ actor, head }: Reading) =>
  allPages((after: BaseTableCursor | null) =>
    listBaseTables(actor, head.id, { limit: PAGE, after }),
  );

/** All fields of a table with their options. A table has some hundred at most. */
async function columnsOf(
  { actor, head }: Reading,
  tableId: string,
): Promise<Column[]> {
  const options = (at: { baseId: string; tableId: string; fieldId: string }) =>
    Array.fromAsync(
      allPages((after: BaseFieldOptionCursor | null) =>
        listBaseFieldOptions(actor, at.baseId, at.tableId, at.fieldId, {
          limit: PAGE,
          after,
        }),
      ),
    );
  const columns: Column[] = [];
  for await (const field of allPages((after: BaseFieldCursor | null) =>
    listBaseFields(actor, head.id, tableId, { limit: PAGE, after }),
  )) {
    const read = field.lookup?.target;
    columns.push(
      toColumn(
        field,
        head.id,
        hasOptions(field.type)
          ? await options({ baseId: head.id, tableId, fieldId: field.id })
          : [],
        read && hasOptions(read.type) ? await options(read) : [],
      ),
    );
  }
  return columns;
}

/** The entries of a table, page by page, once the names of the accounts in them are known. */
async function* entryPages(
  reading: Reading,
  tableId: string,
  columns: Column[],
) {
  const { actor, head, people, formulas, enterPlaces } = reading;
  for await (const page of allPages(
    async (after: ExportedEntryCursor | null) => {
      const found = await listBaseEntriesForExport(actor, head.id, tableId, {
        limit: ENTRY_PAGE,
        after,
        reading: formulas,
      });
      return found && { items: [found.items], next: found.next };
    },
  )) {
    await enterPlaces([head.id]);
    await learnNames(
      reading,
      page.flatMap((entry) => accountsIn(entry, columns)),
    );
    yield {
      entries: await withSeenTexts(reading, page, "description"),
      people,
    };
  }
}

async function learnNames(
  { actor, head, people }: Reading,
  accounts: string[],
): Promise<void> {
  const unknown = new Set(accounts.filter((id) => !people.has(id)));
  if (unknown.size === 0) return;
  for (const { id, name } of await namePeopleForExport(actor, head.id, [
    ...unknown,
  ])) {
    people.set(id, name);
  }
}

/** The same objects with HIDDEN_TARGET in their texts for what the actor does not see. */
async function withSeenTexts<
  K extends string,
  T extends Record<K, string | null>,
>({ actor, head }: Reading, objects: T[], key: K): Promise<T[]> {
  const instance = readAuthEnv().publicUrl;
  const targets = objects.flatMap((object) =>
    textTargets(object[key] ?? "", instance),
  );
  if (targets.length === 0) return objects;
  const seen = await findSeenTargets(actor, head.id, targets);
  return objects.map((object) => {
    const text: string | null = object[key];
    return text === null
      ? object
      : { ...object, [key]: hideInText(text, instance, seen) };
  });
}

/** The same in the conditions of a view or an app, in place. Notes the accounts in it as well. */
async function hideUnseen(
  { actor, head }: Reading,
  collected: Collected,
  value: unknown,
): Promise<void> {
  const { conditions } = collected;
  noteAccounts(collected, value);
  const targets: ExportTarget[] = conditionTargets(value, conditions);
  hideInConditions(
    value,
    conditions,
    await findSeenTargets(actor, head.id, targets),
  );
}

async function* tables(reading: Reading, collected: Collected) {
  for await (const table of tablesOf(reading)) {
    const columns = await columnsOf(reading, table.id);
    yield {
      id: table.id,
      name: table.name,
      description: table.description,
      fields: await fields(reading, collected, columns),
      entries: new StreamedList(entries(reading, collected, table, columns)),
      comments: new StreamedList(comments(reading, table)),
      views: new StreamedList(views(reading, collected, table)),
    };
  }
}

async function fields(
  { actor, head }: Reading,
  { conditions, mentioned }: Collected,
  columns: Column[],
) {
  const outside = columns.flatMap(({ field: { link, lookup } }) =>
    [link?.target, lookup?.target].filter(
      (target) => target && target.baseId !== head.id,
    ),
  );
  const names = await nameTablesForExport(
    actor,
    outside.map((target) => target!.tableId),
    outside.flatMap((target) => target!.fieldId ?? []),
  );
  return columns.map((column) => {
    const { id, type, defaultValue } = column.field;
    const kind = conditionKind(column.field);
    if (kind) conditions.set(id, kind);
    if (type === "person" && defaultValue) mentioned.add(String(defaultValue));
    return exportedField(column, head.id, names);
  });
}

async function* entries(
  reading: Reading,
  { named, files }: Collected,
  table: BaseTable,
  columns: Column[],
) {
  const { seesHistory } = reading.head;
  for await (const page of entryPages(reading, table.id, columns)) {
    for (const entry of page.entries) {
      const lists = [entry.attachments, ...Object.values(entry.files ?? {})];
      for (const { files: some } of lists) {
        for (const { id, name } of some) files.set(id, name);
      }
      for (const id of accountsIn(entry, columns)) named.add(id);
      if (seesHistory) {
        if (entry.createdBy) named.add(entry.createdBy);
        if (entry.updatedBy) named.add(entry.updatedBy);
      }
      yield exportedEntry(entry, columns, page.people, seesHistory);
    }
  }
}

async function* comments(reading: Reading, table: BaseTable) {
  const { actor, head, enterPlaces } = reading;
  for await (const ids of allPages(
    async (after: ExportedEntryCursor | null) => {
      const found = await listBaseEntryIdsForExport(actor, head.id, table.id, {
        limit: ID_PAGE,
        after,
      });
      return found && { items: [found.items], next: found.next };
    },
  )) {
    for await (const page of allPages(async (after: EntryCursor | null) => {
      const { items, next } = await listBaseCommentsForExport(actor, ids, {
        limit: PAGE,
        after,
      });
      return { items: [items.map(({ entry }) => entry)], next };
    })) {
      if (page.length === 0) continue;
      await enterPlaces([head.id]);
      yield* await withSeenTexts(reading, page, "body");
    }
  }
}

async function* views(
  reading: Reading,
  collected: Collected,
  table: BaseTable,
) {
  const { actor, head } = reading;
  for await (const view of allPages((after: BaseViewCursor | null) =>
    listBaseViews(actor, head.id, table.id, { limit: PAGE, after }),
  )) {
    const { id, name, shared, own, presentation, options } = view;
    await hideUnseen(reading, collected, options);
    yield { id, name, shared, own, presentation, options };
  }
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Every id could be one of an account: whoever names them only takes those that see the base. */
function noteAccounts(
  collected: Pick<Collected, "mentioned">,
  value: unknown,
): void {
  if (typeof value === "string") {
    if (UUID.test(value)) collected.mentioned.add(value.toLowerCase());
  } else if (typeof value === "object" && value !== null) {
    for (const inside of Object.values(value)) noteAccounts(collected, inside);
  }
}

const exportedRule = ({
  id,
  active,
  pauseReason,
  account,
  createdAt,
  trigger,
  action,
}: BaseAutomation) => ({
  id,
  active,
  pauseReason,
  account,
  createdAt,
  trigger,
  action,
});
/** An address can hold a secret in its path or query, as those of many chats do. */
const exportedWebhook = ({
  id,
  url,
  events,
  tableIds,
  active,
  pauseReason,
  account,
  createdAt,
}: BaseWebhook) => ({
  id,
  origin: new URL(url).origin,
  events,
  tableIds,
  active,
  pauseReason,
  account,
  createdAt,
});

async function* apps(reading: Reading, collected: Collected) {
  const { actor, head, enterPlaces } = reading;
  for await (const app of allPages(
    (after: { position: string; id: string } | null) =>
      listBaseApps(actor, head.id, { limit: PAGE, after }),
  )) {
    await enterPlaces([head.id]);
    const { id, name, description, icon, color, publishedAt } = app;
    const published = publishedAt
      ? await openBaseApp(actor, head.id, id)
      : null;
    if (publishedAt && !published) {
      throw new Error("A published app cannot be read");
    }
    const parts = {
      published: published && {
        document: published.app,
        views: published.views,
      },
      draft: await draftOf(reading, app),
    };
    await hideUnseen(reading, collected, parts);
    yield {
      ...{ id, name, description, icon, color, publishedAt, ...parts },
      versions: app.management
        ? new StreamedList(appVersions(reading, collected, id))
        : null,
    };
  }
}

async function draftOf({ actor, head }: Reading, { id, management }: BaseApp) {
  if (!management) return null;
  const found = await getBaseAppDraft(actor, head.id, id);
  if (found.status !== "ok") throw new Error("A draft cannot be read");
  const { document, updatedAt } = found.draft;
  return { document, updatedAt };
}

/** One content at a time, because each can have some megabytes. */
async function* appVersions(
  reading: Reading,
  collected: Collected,
  appId: string,
) {
  const { actor, head } = reading;
  for await (const { number } of allPages(async (after: number | null) => {
    const page = await listBaseAppVersions(actor, head.id, appId, {
      limit: PAGE,
      after,
    });
    return page.status === "ok" ? page : null;
  })) {
    const found = await getBaseAppVersion(actor, head.id, appId, number);
    if (found.status !== "ok") throw new Error("A version cannot be read");
    const { publishedAt, publishedBy, document, views } = found.version;
    const contents = { document, views };
    await hideUnseen(reading, collected, contents);
    yield { number, publishedAt, publishedBy, ...contents };
  }
}

async function* persons(
  { actor, head, people }: Reading,
  { named, mentioned }: Collected,
) {
  const ofEntries = [...named].filter((id) => !people.has(id));
  const others = [...mentioned].filter((id) => !named.has(id));
  for (const [ids, isMentioned] of [
    [ofEntries, false],
    [others, true],
  ] as const) {
    for (let at = 0; at < ids.length; at += ID_PAGE) {
      const some = ids.slice(at, at + ID_PAGE);
      const found = isMentioned
        ? await namePeopleForExport(actor, head.id, [], some)
        : await namePeopleForExport(actor, head.id, some);
      for (const { id, name } of found) {
        people.set(id, name);
        named.add(id);
      }
    }
  }
  for (const id of named) {
    const name = people.get(id);
    if (name !== undefined) yield { id, name };
  }
}

async function* files({ actor, onFile }: Reading, { files: named }: Collected) {
  const ids = [...named.keys()].sort();
  for (let at = 0; at < ids.length; at += PAGE) {
    const some = ids.slice(at, at + PAGE);
    const released = new Map(
      (await getFilesForArchive(actor, some)).map((file) => [file.id, file]),
    );
    for (const id of some) {
      const file = released.get(id);
      // Only its uploader sees one that the virus scan has not released yet.
      if (!file) {
        yield { id, name: named.get(id)!, path: null };
        continue;
      }
      const { name, size, contentType, sha256, version } = file;
      const path = pathInArchive(id, name);
      onFile?.({ id, version, path });
      yield { id, name, size, contentType, sha256, version, path };
    }
  }
}

/** The document of the base for jsonText, alone or as a part of another one. */
export function baseDocument(head: BaseHead, context: BaseExportContext) {
  const reading = startBase(head, context);
  const collected: Collected = {
    named: new Set(),
    mentioned: new Set(),
    files: new Map(),
    conditions: new Map(),
  };
  const automations = head.automations?.map(exportedRule) ?? null;
  noteAccounts(collected, automations);
  // Each list relies on what the ones before it have collected.
  return {
    ...head.document,
    tables: new StreamedList(tables(reading, collected)),
    automations,
    webhooks: head.webhooks?.map(exportedWebhook) ?? null,
    apps: new StreamedList(apps(reading, collected)),
    persons: new StreamedList(persons(reading, collected)),
    files: new StreamedList(files(reading, collected)),
  };
}

/** The CSV of every table below the folder. */
export async function* baseTableFiles(
  head: BaseHead,
  context: BaseExportContext,
  folder: string,
): AsyncGenerator<ZipEntry> {
  const reading = startBase(head, context);
  const csvName = uniqueNames();
  for await (const { id, name } of tablesOf(reading)) {
    yield {
      name: `${folder}/${csvName(safeBaseName(name, "Tabelle"), ".csv")}`,
      content: blocks(csvText(reading, id)),
    };
  }
}

async function* csvText(reading: Reading, tableId: string) {
  const columns = await columnsOf(reading, tableId);
  yield csvHeader(columns);
  for await (const page of entryPages(reading, tableId, columns)) {
    for (const entry of page.entries) yield csvRow(entry, columns, page.people);
  }
}

/**
 * A base as a ZIP: base.json, tables/ with a CSV per table, files/ with the newest released version of the files at its
 * entries, and missing.json with those that are not to be had. Whoever sees the base exports what it reads there. The
 * download breaks off like the export of a workspace.
 */
export async function exportBase(
  actor: Actor,
  baseId: string,
  options: { authenticated: () => Promise<boolean>; signal?: AbortSignal },
): Promise<HeldDelivery> {
  const found = await getBaseExportHead(actor, baseId);
  if (!found) return { status: "not_found" };
  return heldDelivery(
    actor,
    found.workspaceId,
    {
      ...options,
      archive: true,
      needed: { "project.view": [found.base.id] },
      readHeld: readHeldEverywhere,
    },
    () => readBaseHead(actor, baseId),
    (head, context) => ({
      fileName: `${safeBaseName(head.name, "Base")}-Export.zip`,
      source: gathered(zip(archiveEntries(actor, head, context))),
    }),
  );
}

async function* archiveEntries(
  actor: Actor,
  head: BaseHead,
  { demand, check, documentDone, signal }: HeldContext,
): AsyncGenerator<ZipEntry> {
  // Few bytes each, as many as the directory of the archive holds as well.
  const files: FileVersion[] = [];
  const context: BaseExportContext = {
    actor,
    enterPlaces: (ids) => demand({ "project.view": ids }),
    onFile: (file) => files.push(file),
  };
  yield {
    name: "base.json",
    content: blocks(jsonText(baseDocument(head, context))),
  };
  yield* baseTableFiles(head, context, "tables");
  await documentDone();
  const missing: MissingFile[] = [];
  yield* fileEntries(files, missing, { actor, check, signal });
  yield {
    name: "missing.json",
    data: Buffer.from(JSON.stringify({ files: missing })),
  };
}
