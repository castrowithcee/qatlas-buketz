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
import {
  isRule,
  listBaseAutomations,
  type BaseAutomation,
} from "@/lib/automations";
import {
  countBaseTrash,
  findSeenTargets,
  getAccountNames,
  getBaseExportHead,
  listBaseCommentsForExport,
  listBaseEntriesForExport,
  listBaseEntryIdsForExport,
  listBaseFieldOptions,
  listBaseFields,
  listBaseTables,
  listBaseViews,
  nameTablesForExport,
  type BaseField,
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
import {
  getFilesForArchive,
  listFileFoldersForExport,
  listFilesForExport,
} from "@/lib/files";
import {
  BASE_FORMAT,
  BASE_FORMAT_VERSION,
  type SourceField,
} from "@/lib/import/bases/format";
import { readAllHeldPermissions } from "@/lib/permissions";
import type { ExportScope } from "@/lib/places/private";
import { listBaseWebhooks, type BaseWebhook } from "@/lib/webhooks";
import {
  listStoredWorkflows,
  type StoredWorkflow,
} from "@/lib/workflows/operations";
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
  exportedFields,
  exportedName,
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
 * its files and of those that its entries name. Everything is read page by page through the operations of the areas that own
 * the data,
 * whose access checks apply. The document and the CSV files need the snapshot, the contents do not.
 */

const PAGE = 100;
/** As many as the API gives at once: each of them can hold some megabytes of text. */
const ENTRY_PAGE = 100;
const ID_PAGE = 1000;
/** Of a table, for the formulas that a page of entries has no time for. */
const CALCULATION_MS = 30_000;

type BaseHead = {
  id: string;
  workspaceId: string;
  name: string;
  /** What the document says before its lists. */
  document: object;
  /** Null for whoever may not know whether there are any. */
  automations: BaseAutomation[] | null;
  workflows: StoredWorkflow[] | null;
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
  const { base, workspaceId, exportedBy, asOf, seesHistory } = head;
  const automations = await listBaseAutomations(actor, base.id);
  const webhooks = await listBaseWebhooks(actor, base.id);
  const trash: BaseTrashCounts | null = await countBaseTrash(actor, base.id);
  return {
    id: base.id,
    workspaceId,
    name: base.name,
    seesHistory,
    asOf,
    automations:
      automations.status === "ok" ? automations.items.filter(isRule) : null,
    workflows: await listStoredWorkflows(actor, { kind: "base", id: base.id }),
    webhooks: webhooks.status === "ok" ? webhooks.items : null,
    document: {
      format: BASE_FORMAT,
      formatVersion: BASE_FORMAT_VERSION,
      exportedAt: asOf,
      exportedBy: personOf(exportedBy),
      source: `qatlas-one:${base.id}`,
      base: { ...base, symbol: await exportedSymbol(actor, base.id) },
      notIncluded: {
        parts: [
          "trash",
          "history",
          "earlier_file_versions",
          "automation_runs",
          "webhook_deliveries",
          "diagram_layout",
          "access",
        ],
        trash,
      },
    },
  };
}

const personOf = ({ id, name }: { id: string; name: string }) => ({
  id,
  name: exportedName(name),
});

export type BaseExportContext = {
  actor: Actor;
  /** own: about the own personal area, whose archive only has the contents of the files in it. */
  scope?: ExportScope;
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
  baseId: string;
  /** The base again when all of it is in the file, null for a table by itself. */
  within: string | null;
  seesHistory: boolean;
  /** Of the accounts named so far. As many as there are at most, however large the base is. */
  people: Map<string, string>;
  formulas: FormulaReading;
};
const startBase = (
  { id, seesHistory, asOf }: BaseHead,
  context: BaseExportContext,
): Reading => ({
  ...context,
  baseId: id,
  within: id,
  seesHistory,
  people: new Map(),
  formulas: startReading([], asOf),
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

const tablesOf = ({ actor, baseId }: Reading) =>
  allPages((after: BaseTableCursor | null) =>
    listBaseTables(actor, baseId, { limit: PAGE, after }),
  );

/** All fields of a table with their options. A table has some hundred at most. */
async function columnsOf(
  { actor, baseId, within }: Reading,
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
    listBaseFields(actor, baseId, tableId, { limit: PAGE, after }),
  )) {
    const read = field.lookup?.target;
    columns.push(
      toColumn(
        field,
        within,
        hasOptions(field.type)
          ? await options({ baseId: baseId, tableId, fieldId: field.id })
          : [],
        read && hasOptions(read.type) ? await options(read) : [],
      ),
    );
  }
  return columns;
}

/** The entries of a table as they are, page by page, once the names of the accounts in them are known. */
async function* entryPages(
  reading: Reading,
  tableId: string,
  columns: Column[],
) {
  const { actor, baseId, formulas, enterPlaces } = reading;
  const budget = { ms: CALCULATION_MS };
  for await (const page of allPages(
    async (after: ExportedEntryCursor | null) => {
      const found = await listBaseEntriesForExport(actor, baseId, tableId, {
        limit: ENTRY_PAGE,
        after,
        reading: formulas,
        budget,
      });
      return found && { items: [found.items], next: found.next };
    },
  )) {
    await enterPlaces([baseId]);
    await learnNames(
      reading,
      page.flatMap((entry) => accountsIn(entry, columns)),
    );
    yield page;
  }
}

/** An account that is not there any more has a name as well, because the entries name it. */
async function learnNames(
  { actor, people }: Reading,
  accounts: Iterable<string>,
): Promise<void> {
  const unknown = [...new Set(accounts)].filter((id) => !people.has(id));
  for (let at = 0; at < unknown.length; at += ID_PAGE) {
    const some = unknown.slice(at, at + ID_PAGE);
    const names = await getAccountNames(actor, some);
    for (const id of some) {
      people.set(id, exportedName(names.get(id) ?? "Gelöschtes Konto"));
    }
  }
}

/** The same objects with HIDDEN_TARGET in their texts for what the actor does not see. */
async function withSeenTexts<
  K extends string,
  T extends Record<K, string | null>,
>({ actor, baseId }: Reading, objects: T[], key: K): Promise<T[]> {
  const instance = readAuthEnv().publicUrl;
  const targets = objects.flatMap((object) =>
    textTargets(object[key] ?? "", instance),
  );
  if (targets.length === 0) return objects;
  const seen = await findSeenTargets(actor, baseId, targets);
  return objects.map((object) => {
    const text: string | null = object[key];
    return text === null
      ? object
      : { ...object, [key]: hideInText(text, instance, seen) };
  });
}

/** The same in the conditions of a view or an app, in place. Notes the accounts in it as well. */
async function hideUnseen(
  { actor, baseId }: Reading,
  collected: Collected,
  value: unknown,
): Promise<void> {
  const { conditions } = collected;
  noteAccounts(collected, value);
  const targets: ExportTarget[] = conditionTargets(value, conditions);
  hideInConditions(
    value,
    conditions,
    await findSeenTargets(actor, baseId, targets),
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
  reading: Reading,
  { conditions, mentioned }: Collected,
  columns: Column[],
) {
  for (const { field } of columns) {
    const { id, type, defaultValue } = field;
    const kind = conditionKind(field);
    if (kind) conditions.set(id, kind);
    if (type === "person" && defaultValue) mentioned.add(String(defaultValue));
  }
  return sourceFields(reading, columns);
}

async function sourceFields(
  { actor, within }: Reading,
  columns: Column[],
): Promise<SourceField[]> {
  const outside = columns.flatMap(({ field: { link, lookup } }) =>
    [link?.target, lookup?.target].filter(
      (target) => target && target.baseId !== within,
    ),
  );
  const names = await nameTablesForExport(
    actor,
    outside.map((target) => target!.tableId),
    outside.flatMap((target) => target!.fieldId ?? []),
  );
  return exportedFields(columns, within, names);
}

async function* entries(
  reading: Reading,
  { named, files }: Collected,
  table: BaseTable,
  columns: Column[],
) {
  const { seesHistory, people } = reading;
  for await (const page of entryPages(reading, table.id, columns)) {
    for (const entry of await withSeenTexts(reading, page, "description")) {
      const lists = [entry.attachments, ...Object.values(entry.files ?? {})];
      for (const { files: some } of lists) {
        for (const { id, name } of some) files.set(id, name);
      }
      for (const id of accountsIn(entry, columns)) named.add(id);
      if (seesHistory) {
        if (entry.createdBy) named.add(entry.createdBy);
        if (entry.updatedBy) named.add(entry.updatedBy);
      }
      yield exportedEntry(entry, columns, people, seesHistory);
    }
  }
}

async function* comments(reading: Reading, table: BaseTable) {
  const { actor, baseId, enterPlaces } = reading;
  for await (const ids of allPages(
    async (after: ExportedEntryCursor | null) => {
      const found = await listBaseEntryIdsForExport(actor, baseId, table.id, {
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
      await enterPlaces([baseId]);
      yield* await withSeenTexts(reading, page, "body");
    }
  }
}

async function* views(
  reading: Reading,
  collected: Collected,
  table: BaseTable,
) {
  const { actor, baseId } = reading;
  for await (const view of allPages((after: BaseViewCursor | null) =>
    listBaseViews(actor, baseId, table.id, { limit: PAGE, after }),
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
  account: account && personOf(account),
  createdAt,
  trigger,
  action,
});
const exportedWorkflow = ({ hides, account, ...workflow }: StoredWorkflow) => {
  void hides;
  return { ...workflow, account: account && personOf(account) };
};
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
  account: account && personOf(account),
  createdAt,
});

async function* apps(reading: Reading, collected: Collected) {
  const { actor, baseId, enterPlaces } = reading;
  for await (const app of allPages(
    (after: { position: string; id: string } | null) =>
      listBaseApps(actor, baseId, { limit: PAGE, after }),
  )) {
    await enterPlaces([baseId]);
    const { id, name, description, icon, color, publishedAt } = app;
    const published = publishedAt ? await openBaseApp(actor, baseId, id) : null;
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

async function draftOf(
  { actor, baseId }: Reading,
  { id, management }: BaseApp,
) {
  if (!management) return null;
  const found = await getBaseAppDraft(actor, baseId, id);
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
  const { actor, baseId } = reading;
  for await (const { number } of allPages(async (after: number | null) => {
    const page = await listBaseAppVersions(actor, baseId, appId, {
      limit: PAGE,
      after,
    });
    return page.status === "ok" ? page : null;
  })) {
    const found = await getBaseAppVersion(actor, baseId, appId, number);
    if (found.status !== "ok") throw new Error("A version cannot be read");
    const { publishedAt, publishedBy, document, views } = found.version;
    const contents = { document, views };
    await hideUnseen(reading, collected, contents);
    yield { number, publishedAt, publishedBy, ...contents };
  }
}

async function* persons(reading: Reading, { named, mentioned }: Collected) {
  const { actor, baseId, people } = reading;
  await learnNames(reading, named);
  for (const id of named) yield { id, name: people.get(id)! };
  const others = [...mentioned].filter((id) => !named.has(id));
  for (let at = 0; at < others.length; at += ID_PAGE) {
    const some = others.slice(at, at + ID_PAGE);
    for (const [id, name] of await getAccountNames(actor, some, baseId)) {
      yield { id, name: exportedName(name) };
    }
  }
}

async function* folders(
  { actor, baseId, enterPlaces }: Reading,
  workspaceId: string,
) {
  await enterPlaces([baseId]);
  for await (const { id, name, parentId } of allPages((after: string | null) =>
    listFileFoldersForExport(actor, workspaceId, {
      ...{ limit: PAGE, after, baseId },
    }),
  )) {
    yield { id, name, parentId };
  }
}

/** All files of the base and the others that its entries name, each once. */
async function* files(
  { actor, baseId, scope, enterPlaces, onFile }: Reading,
  { files: named }: Collected,
  workspaceId: string,
) {
  await enterPlaces([baseId]);
  /** Of the files of the base itself. */
  const folderOf = new Map<string, string | null>();
  for await (const { file } of allPages((after: string | null) =>
    listFilesForExport(actor, workspaceId, { limit: PAGE, after, baseId }),
  )) {
    named.set(file.id, file.name);
    folderOf.set(file.id, file.folderId);
  }
  const ids = [...named.keys()].sort();
  for (let at = 0; at < ids.length; at += PAGE) {
    const some = ids.slice(at, at + PAGE);
    const released = new Map(
      (await getFilesForArchive(actor, some)).map((file) => [file.id, file]),
    );
    const inScope =
      scope === "own"
        ? new Set(
            (await getFilesForArchive(actor, some, scope)).map(({ id }) => id),
          )
        : released;
    for (const id of some) {
      const folder = folderOf.has(id) && { folderId: folderOf.get(id)! };
      const file = released.get(id);
      // Only its uploader sees one that the virus scan has not released yet.
      if (!file) {
        yield { id, name: named.get(id)!, path: null, ...folder };
        continue;
      }
      const { name, size, contentType, sha256, version } = file;
      const path = inScope.has(id) ? pathInArchive(id, name) : null;
      if (path !== null) onFile?.({ id, version, path });
      yield { id, name, size, contentType, sha256, version, path, ...folder };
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
  const workflows = head.workflows?.map(exportedWorkflow) ?? null;
  noteAccounts(collected, [automations, workflows]);
  // Each list relies on what the ones before it have collected.
  return {
    ...head.document,
    tables: new StreamedList(tables(reading, collected)),
    automations,
    workflows,
    webhooks: head.webhooks?.map(exportedWebhook) ?? null,
    apps: new StreamedList(apps(reading, collected)),
    persons: new StreamedList(persons(reading, collected)),
    folders: new StreamedList(folders(reading, head.workspaceId)),
    files: new StreamedList(files(reading, collected, head.workspaceId)),
  };
}

/** The CSV of every table below the folder. */
async function* baseTableFiles(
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
    for (const entry of await withSeenTexts(reading, page, "description")) {
      yield csvRow(entry, columns, reading.people);
    }
  }
}

export type ListedBase = { id: string; name: string; path: string };

/**
 * Bases in an archive that has more, below bases/: the document of each and beside it a folder with the CSV of its
 * tables. listed gets where each document is.
 */
export async function* baseFiles(
  baseIds: AsyncIterable<string> | Iterable<string>,
  context: BaseExportContext,
  listed: ListedBase[],
): AsyncGenerator<ZipEntry> {
  // For files and folders together, because a base can have the name of the file of another one.
  const newName = uniqueNames();
  for await (const id of baseIds) {
    const head = await readListedBase(id, context);
    const file = newName(safeBaseName(head.name, "Base"), ".json");
    const folder = newName(file.slice(0, -".json".length), "");
    const path = `bases/${file}`;
    listed.push({ id, name: head.name, path });
    yield {
      name: path,
      content: blocks(jsonText(baseDocument(head, context))),
    };
    yield* baseTableFiles(head, context, `bases/${folder}`);
  }
}

/** The same as entries of a list, for a document without files beside it. */
export async function* baseDocuments(
  baseIds: AsyncIterable<string>,
  context: BaseExportContext,
) {
  for await (const id of baseIds) {
    const head = await readListedBase(id, context);
    yield { id, name: head.name, document: baseDocument(head, context) };
  }
}

async function readListedBase(
  id: string,
  { actor, enterPlaces }: BaseExportContext,
): Promise<BaseHead> {
  await enterPlaces([id]);
  const head = await readBaseHead(actor, id);
  if (!head) throw new Error("A listed base cannot be read");
  return head;
}

/**
 * A table without the rest of its base, for whoever makes something else of it: what its fields lead to is told by
 * name, also within the base, and texts are as they were written. people has the names of all accounts in the
 * entries that were read so far.
 */
export async function readSingleTable(
  actor: Actor,
  { id, baseId }: Pick<BaseTable, "id" | "baseId">,
) {
  const reading: Reading = {
    ...{ actor, baseId, within: null, seesHistory: true },
    ...{ people: new Map(), formulas: startReading() },
    enterPlaces: async () => {},
  };
  const columns = await columnsOf(reading, id);
  const sources = await sourceFields(reading, columns);
  return {
    fields: columns.map(
      ({ field }, i): { field: BaseField; source: SourceField } => ({
        field,
        source: sources[i]!,
      }),
    ),
    people: reading.people,
    entries: (async function* () {
      for await (const page of entryPages(reading, id, columns)) {
        for (const entry of page) {
          yield {
            entry,
            source: exportedEntry(entry, columns, reading.people, true),
          };
        }
      }
    })(),
  };
}

/**
 * A base as a ZIP: base.json, tables/ with a CSV per table, files/ with the newest released version of its files and of
 * those at its entries, and missing.json with those that are not to be had. Whoever sees the base exports what it reads there. The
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
      readHeld: readAllHeldPermissions,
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
