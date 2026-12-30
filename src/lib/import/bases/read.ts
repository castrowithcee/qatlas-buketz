import { withCurrentName } from "@/lib/former-name";
import { randomUUID } from "node:crypto";
import { CsvError, decodeCsv } from "../csv";
import type { SkippedRow } from "../columns";
import { withContent, type StoredContent } from "../archive";
import type { ImportJob } from "../job";
import {
  isArchive,
  openArchive,
  unpackFiles,
  type OpenedArchive,
} from "./archive";
import { textOf } from "./compare";
import { analyzeBaseCsv, readBaseCsv } from "./csv";
import { BaseFileError, cutEntries, parsePart } from "./cut";
import {
  archivedEntrySchema,
  archivedStructureSchema,
  BASE_FORMAT,
  BASE_FORMAT_VERSION,
  checkEntry,
  collectLeftOut,
  entrySchema,
  FROM_ARCHIVES,
  isExport,
  keyOf,
  lacksViews,
  linkEnds,
  structureSchema,
  valuesOf,
  type BaseStructure,
  type LinkEnd,
  type SourceEntry,
  type SourceField,
} from "./format";
import type { StoredCsv } from "./index";
import { BaseImportFailure, whileCurrent } from "./job";
import {
  MAX_BASE_FILE_BYTES,
  MAX_BASE_LINKS,
  type BaseImportFormat,
} from "./rules";

/**
 * Reads what was uploaded into app.base_import_item, entry by entry, and the links between the
 * entries beside them. The result does not depend on the mapping or on what is in the base.
 */

/** Per transaction. */
const ENTRIES = 500;
const PART_BYTES = 4 * 1024 * 1024;
const TITLE_MAX_LENGTH = 200;

type Upload = {
  format: BaseImportFormat;
  csv: StoredCsv | null;
} & StoredContent;

const pathOf = (path: readonly PropertyKey[]) =>
  path.join(".").replaceAll("\0", "").slice(0, 300).toWellFormed();

/** The job of the worker for an import that is reading. It overwrites what an earlier try stored. */
export async function readBaseUpload(job: ImportJob): Promise<void> {
  const upload = await whileCurrent(job, async (client) => {
    const { rows } = await client.query<Upload>(
      `SELECT i.format, i.csv, c.storage_key AS "storageKey", c.size::float8 AS size, c.sha256
         FROM base_import i
         JOIN base_import_content c ON c.import_id = i.id AND c.origin_id IS NULL WHERE i.id = $1`,
      [job.importId],
    );
    return rows[0] ?? null;
  });
  if (!upload) return;
  try {
    if (upload.format === "csv") {
      await readCsvUpload(job, upload.csv ?? {}, await load(upload));
    } else if (await isArchive(upload)) {
      const opened = await openArchive(upload);
      await readJsonUpload(job, opened.document, { ...opened, upload });
    } else await readJsonUpload(job, await load(upload));
  } catch (error) {
    if (error instanceof CsvError) {
      throw new BaseImportFailure("invalid_csv", {
        path: error.field,
        message: error.message,
      });
    }
    if (error instanceof BaseFileError) {
      throw new BaseImportFailure(error.code, {
        path: pathOf(error.path),
        message: error.message,
      });
    }
    throw error;
  }
}

const load = (upload: StoredContent): Promise<Buffer> =>
  withContent(upload, async (content) => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of content) {
      size += (chunk as Buffer).length;
      if (size > MAX_BASE_FILE_BYTES) throw new BaseImportFailure("too_large");
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  });

async function readCsvUpload(
  job: ImportJob,
  csv: StoredCsv,
  bytes: Buffer,
): Promise<void> {
  const text = decodeCsv(bytes);
  if (!csv.reading) {
    const analysis = analyzeBaseCsv(text, csv.delimiter);
    await whileCurrent(job, (client) =>
      client.query(
        "UPDATE base_import SET status = 'analyzed', csv = $2 WHERE id = $1",
        [job.importId, JSON.stringify({ analysis } satisfies StoredCsv)],
      ),
    );
    return;
  }
  const analysis = csv.analysis ?? analyzeBaseCsv(text, csv.reading.delimiter);
  const { structure, unmappedColumns, missingOriginId, entries } = readBaseCsv(
    text,
    { ...csv.reading, delimiter: analysis.delimiter },
    () => `row-${randomUUID()}`,
  );
  const skipped: SkippedRow[] = [];
  const read: StoredCsv = {
    analysis,
    reading: csv.reading,
    unmappedColumns,
    missingOriginId,
    skipped,
  };
  const rows = function* () {
    for (const entry of entries((row) => skipped.push(row))) {
      yield { table: 0, entry };
    }
  };
  await store(job, structure, rows(), () => {
    const first = skipped[0];
    if (first && structure.tables[0]!.entryCount === 0) {
      throw new CsvError(
        `No row of the file can be imported. The first problem is in line ${first.line}${first.column === null ? "" : `, column ${first.column}`}: ${first.reason}`,
      );
    }
    return { csv: read };
  });
}

async function readJsonUpload(
  job: ImportJob,
  bytes: Buffer,
  /** Where it comes from, with the contents of its files. */
  archive?: OpenedArchive & { upload: StoredContent },
): Promise<void> {
  const cut = cutEntries(bytes);
  const part = parsePart(cut.rest);
  const raw =
    typeof part === "object" && part !== null ? withCurrentName(part) : part;
  // First, because everything else may look different in another version.
  const { format, formatVersion } = (raw ?? {}) as Record<string, unknown>;
  if (format !== BASE_FORMAT) {
    throw new BaseImportFailure("invalid_format", {
      path: "format",
      message: `Expected a file in the format ${BASE_FORMAT}.`,
    });
  }
  if (
    typeof formatVersion === "number" &&
    formatVersion > BASE_FORMAT_VERSION
  ) {
    throw new BaseImportFailure("format_newer");
  }
  const parsed = (
    archive ? archivedStructureSchema : structureSchema
  ).safeParse(raw);
  if (!parsed.success) {
    const { path, message } = parsed.error.issues[0]!;
    throw new BaseImportFailure("invalid_format", {
      path: pathOf(path),
      message,
    });
  }
  const { base, persons, files, tables, source } = parsed.data;
  // Only of an archive.
  const { folders }: Pick<BaseStructure, "base" | "folders"> = parsed.data;
  const leftOut = {
    unknown: new Set<string>(archive?.ignored),
    notTaken: new Set(cut.leftOut),
  };
  collectLeftOut(raw, "", leftOut);
  if (lacksViews(raw, tables)) leftOut.notTaken.add("tables.views");
  const isOwn = isExport(parsed.data);
  const structure: BaseStructure = {
    base,
    persons,
    files,
    tables: tables.map(({ id, name, description, fields, views }) => ({
      id,
      name,
      description,
      fields: fields.map((field) =>
        isOwn && field.sourceType === "formula"
          ? { ...field, ownFormula: true as const }
          : field,
      ),
      entryCount: 0,
      ...(views?.length && { views }),
    })),
    ...(folders && { folders }),
    ignored: [],
    notTaken: [],
  };
  const fields = tables.map(
    (table) => new Map(table.fields.map((field) => [field.id, field])),
  );
  const seen = tables.map(() => new Set<string>());
  const counts = tables.map(() => 0);
  const entries = function* () {
    for (const { table, start, end } of cut.entries) {
      const path = ["tables", table, "entries", counts[table]!++];
      const part = parsePart(bytes.subarray(start, end), path);
      const refuse = (message: string, more: readonly PropertyKey[] = []) =>
        new BaseImportFailure("invalid_format", {
          path: pathOf([...path, ...more]),
          message,
        });
      const read = (archive ? archivedEntrySchema : entrySchema).safeParse(
        part,
      );
      if (!read.success) {
        const issue = read.error.issues[0]!;
        throw refuse(issue.message, issue.path);
      }
      const entry = read.data;
      const wrong = checkEntry(fields[table]!, entry);
      if (wrong) throw refuse(wrong.message, wrong.path);
      if (seen[table]!.has(entry.id))
        throw refuse("It is there twice.", ["id"]);
      seen[table]!.add(entry.id);
      collectLeftOut(part, "entries", leftOut);
      yield { table, entry };
    }
  };
  await store(job, structure, entries(), async () => {
    if (archive) {
      // Last, because whatever is wrong about the rest refuses it before.
      const unpacked = await unpackFiles(job, archive.upload, archive, files);
      if (!unpacked) return null;
      structure.files = unpacked;
      for (const part of FROM_ARCHIVES) leftOut.notTaken.delete(part);
    }
    structure.ignored = [...leftOut.unknown];
    structure.notTaken = [...leftOut.notTaken];
    return { source };
  });
}

type Item = {
  number: number;
  table: string;
  id: string;
  title: string;
  data: SourceEntry;
};
type Link = {
  field: number;
  from: string;
  to: string;
  position: number | null;
  targetPosition: number | null;
};

/** What the entry names of its links, each from the end that comes first in the file. */
function* linksOf(
  table: string,
  entry: SourceEntry,
  ends: ReadonlyMap<string, LinkEnd>,
): Generator<Link> {
  for (const [field, raw] of valuesOf(entry)) {
    const end = ends.get(keyOf(table, field));
    if (!end || !Array.isArray(raw)) continue;
    for (const [index, other] of [...new Set(raw as string[])].entries()) {
      yield end.outgoing
        ? {
            field: end.link,
            from: entry.id,
            to: other,
            position: index + 1,
            targetPosition: null,
          }
        : {
            field: end.link,
            from: other,
            to: entry.id,
            position: null,
            targetPosition: index + 1,
          };
    }
  }
}

type Finished = { source?: string; csv?: StoredCsv };

/** Stores the entries in parts, then what finish adds about the file as a whole. */
async function store(
  job: ImportJob,
  structure: BaseStructure,
  entries: Iterable<{ table: number; entry: SourceEntry }>,
  /** Null when the import no longer waits for this job. */
  finish: () => Finished | Promise<Finished | null>,
): Promise<void> {
  const ends = linkEnds(structure.tables);
  const names = {
    personNames: new Map(structure.persons.map(({ id, name }) => [id, name])),
    files: new Map(structure.files.map((file) => [file.id, file])),
  };
  const titleOf = (first: SourceField | undefined, entry: SourceEntry) => {
    const raw = first && valuesOf(entry).get(first.id);
    if (!first || raw === undefined) return "";
    return textOf({ source: first, options: new Map() }, raw, names)
      .trim()
      .slice(0, TITLE_MAX_LENGTH)
      .toWellFormed();
  };
  let items: Item[] = [];
  let links: Link[] = [];
  let bytes = 0;
  let number = 0;
  let linkCount = 0;
  const flush = async () => {
    const isCurrent = await storePart(job, items, links);
    items = [];
    links = [];
    bytes = 0;
    return isCurrent;
  };
  for (const { table, entry } of entries) {
    const from = structure.tables[table]!;
    number += 1;
    from.entryCount += 1;
    items.push({
      number,
      table: from.id,
      id: entry.id,
      title: titleOf(from.fields[0], entry),
      data: entry,
    });
    bytes += JSON.stringify(entry).length;
    for (const link of linksOf(from.id, entry, ends)) {
      links.push(link);
      linkCount += 1;
    }
    if (linkCount > MAX_BASE_LINKS) {
      throw new BaseImportFailure("too_large", {
        path: "tables",
        message: `At most ${MAX_BASE_LINKS} links. Split the file into several imports.`,
      });
    }
    if (items.length >= ENTRIES || bytes >= PART_BYTES) {
      if (!(await flush())) return;
    }
  }
  if (!(await flush())) return;
  const finished = await finish();
  if (!finished) return;
  const { source, csv } = finished;
  await whileCurrent(job, async (client) => {
    const isKept = csv !== undefined;
    if (!isKept) {
      await client.query(
        "DELETE FROM base_import_content WHERE import_id = $1 AND origin_id IS NULL",
        [job.importId],
      );
    }
    // What was decided about the source before counts until somebody decides about this import.
    await client.query(
      `UPDATE base_import i
          SET status = 'read', source = COALESCE($2, i.source), structure = $3, csv = $4,
              entry_count = $5,
              link_count = (SELECT count(*) FROM base_import_link l WHERE l.import_id = i.id),
              mapping = CASE WHEN i.mapping <> '[]' THEN i.mapping
                ELSE COALESCE((SELECT s.mapping FROM base_import_source s
                                WHERE s.base_id = i.base_id AND s.source = COALESCE($2, i.source)), '[]') END
        WHERE i.id = $1`,
      [
        job.importId,
        source ?? null,
        JSON.stringify(structure),
        csv ? JSON.stringify(csv) : null,
        number,
      ],
    );
  });
}

/** False when the import no longer waits for this job. */
async function storePart(
  job: ImportJob,
  items: Item[],
  links: Link[],
): Promise<boolean> {
  // Of the same link both ends can be in one part.
  const merged = new Map<string, Link>();
  for (const link of links) {
    const key = keyOf(String(link.field), link.from, link.to);
    const other = merged.get(key);
    merged.set(key, {
      ...link,
      position: link.position ?? other?.position ?? null,
      targetPosition: link.targetPosition ?? other?.targetPosition ?? null,
    });
  }
  const isCurrent = await whileCurrent(job, async (client) => {
    if (items.length > 0) {
      await client.query(
        `INSERT INTO base_import_item
           (import_id, workspace_id, number, origin_table, origin_id, title, data)
         SELECT i.id, i.workspace_id, r.number, r."table", r.id, r.title, r.data
           FROM base_import i,
                jsonb_to_recordset($2::jsonb)
                  AS r (number integer, "table" text, id text, title text, data jsonb)
          WHERE i.id = $1
         ON CONFLICT (import_id, number) DO UPDATE
           SET origin_table = excluded.origin_table, origin_id = excluded.origin_id,
               title = excluded.title, data = excluded.data`,
        [job.importId, JSON.stringify(items)],
      );
    }
    if (merged.size > 0) {
      await client.query(
        `INSERT INTO base_import_link AS l
           (import_id, workspace_id, field, from_id, to_id, position, target_position)
         SELECT i.id, i.workspace_id, r.field, r."from", r."to", r.position, r."targetPosition"
           FROM base_import i,
                jsonb_to_recordset($2::jsonb)
                  AS r (field integer, "from" text, "to" text, position integer, "targetPosition" integer)
          WHERE i.id = $1
         ON CONFLICT (import_id, field, from_id, to_id) DO UPDATE
           SET position = COALESCE(excluded.position, l.position),
               target_position = COALESCE(excluded.target_position, l.target_position)`,
        [job.importId, JSON.stringify([...merged.values()])],
      );
    }
    return true;
  });
  return isCurrent ?? false;
}
