import { BASE_FORMAT, BASE_FORMAT_VERSION } from "@/lib/import/bases/format";
import {
  MAX_BASE_ENTRIES,
  MAX_BASE_FILE_BYTES,
} from "@/lib/import/bases/rules";
import { HIDDEN_TARGET } from "@/lib/pages/format/types";
import {
  MAX_ARCHIVE_ENTRIES,
  MAX_ENTRY_BYTES,
  MAX_INPUT_BYTES,
} from "@/lib/reader/protocol";
import type { Endpoint } from "../contract";
import { baseParamsSchema } from "./zugriff";

/** The export of a base, part of the area of the bases. */

const MB = 1024 * 1024;

export const baseExportEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/bases/{baseId}/export/archive",
    right: "export",
    summary: "Download a base with its files as a ZIP",
    description: [
      `For everybody who sees the base, with a session or a token that reaches it. It holds what the account reads there, and the right to export opens nothing else. base.json has the format ${BASE_FORMAT} in version ${BASE_FORMAT_VERSION}, which POST /api/v1/base-imports/{importId}/content takes and describes, but whatever the size: an import takes at most ${MAX_BASE_ENTRIES} entries, a base.json of ${MAX_BASE_FILE_BYTES / MB} MiB, a ZIP of ${MAX_INPUT_BYTES / MB} MiB with ${MAX_ARCHIVE_ENTRIES} files in it and ${MAX_ENTRY_BYTES / MB} MiB per file.`,
      "It has the tables with their fields, options, entries, comments and views, the apps, the persons that entries name, and by id the folders for files, all files of the base and the others that entries name. A file of the base has its folderId. A field whose values are still converted to its type has conversion. Formulas are there as they are stored, with the ids of the fields, and the values are their results. Links to entries of the same base are ids, all others { id, name }. Of linked targets and files that the account does not see an entry only has the number in hidden, by field.",
      `In descriptions, comments, views and apps ${HIDDEN_TARGET} stands in the place of a reference, a mention or an address of something that the account does not see, that is gone or that there never was, without a difference. Other text stays as it was written.`,
      "Rules, the drafts of apps, their versions and apps that are not published are only there for who may manage the base, webhooks for a token only when it has the right to automate as well. Of a webhook the address is cut to its origin, because the rest can hold a secret. Who worked on an entry and when needs the permission to see the history. A personal view is only in the export of its author. The trash, the history, earlier versions of files, the logs of rules and webhooks, the arrangement of the diagram of relations and the access to the base (members, groups, roles) are not part of it, see notIncluded, which tells how much is in the trash to who may look into it.",
      "tables/ holds a CSV per table for people and spreadsheets: UTF-8 with byte order mark, semicolons, decimal commas, names instead of ids, and values that a spreadsheet would run as a formula start with an apostrophe. files/{id}/ holds the newest released version of every file of the base and of every other that an entry names, at the path in base.json. missing.json comes last and names every file without its content as { files: [{ id, version, reason }] }: blocked, replaced, unavailable or incomplete, as in the archive of a workspace.",
      "base.json and the CSV files are one state of the database, changes during the download do not appear. The archive may need ZIP64 and is only complete when it ends with its directory: it breaks off when the account loses access to something in the workspace, when the reader stops reading for a minute, when everything before the files takes an hour and when the files take 12 hours. One export runs per account at a time, another one answers 429, and 503 when too many run for others, both with Retry-After.",
    ].join("\n\n"),
    params: baseParamsSchema,
    limit: "exports",
    responses: { 200: "binary" },
    errors: [503],
  },
];
