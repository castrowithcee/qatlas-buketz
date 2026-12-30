import { fileContentResponse } from "@/app/api/v1/files/content-answer";
import {
  APP_ENTRY_FIELDS,
  appEntriesQuery,
  appEntryChangeSchema,
  appEntryListQuerySchema,
  appViewSummaryQuerySchema,
} from "@/lib/api/endpoints/app-entries";
import { fileContentQuerySchema } from "@/lib/api/endpoints/dateien";
import { errors } from "@/lib/api/errors";
import { runIdempotent } from "@/lib/api/idempotency";
import { parseBody } from "@/lib/api/input";
import {
  formattedResponse,
  invalidCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import type { ApiContext } from "@/lib/api/route";
import { sealer } from "@/lib/api/seal";
import {
  changeAppEntry,
  getAppEntry,
  getAppFile,
  getChangedAppEntry,
  listAppEntries,
  readAppChart,
  summarizeAppView,
  WITHOUT_ACCOUNT,
  type AppEntryCursor,
  type AppPlace,
  type AppReader,
} from "@/lib/apps";
import type { InvalidQuery } from "@/lib/bases/entry-filter";

/** Sealed: the place in the table would tell how much of it is held back. */
const { seal, unseal } = sealer("qatlas-one app entries cursor");
/** So does the number of its digits, which the length of a cursor would tell. JSON.parse skips the spaces. */
const padded = (text: string) =>
  text.padEnd(Math.ceil(text.length / 256) * 256);

const appQueryRefusal = ({ field, message }: InvalidQuery) =>
  field === "cursor" ? invalidCursor() : errors.invalidRequest(message, field);

/**
 * The page of entries that the request asks for, of a list or of a view. Like all here that only reads it can also
 * answer as it does a person, for whoever may see the app with the eyes of that one, or as everybody gets a public app.
 * The API has no way to ask for either.
 */
export async function appEntryList(
  request: Request,
  reader: AppReader,
  place: AppPlace,
  personId?: string,
): Promise<Response> {
  const { limit, cursor, fields, ...sent } = parseQuery(
    appEntryListQuerySchema,
    new URL(request.url),
  );
  const query = appEntriesQuery(sent);
  const bound = JSON.stringify([
    reader === WITHOUT_ACCOUNT ? null : reader.accountId,
    place,
    query,
    ...(personId === undefined ? [] : [personId]),
  ]);
  const opened =
    cursor === undefined
      ? null
      : unseal(Buffer.from(cursor, "base64url"), bound);
  if (cursor !== undefined && opened === null) throw invalidCursor();
  const page = await listAppEntries(
    reader,
    place,
    {
      ...query,
      limit,
      after: opened === null ? null : (JSON.parse(opened) as AppEntryCursor),
    },
    personId,
  );
  if (page.status === "not_found") throw errors.notFound();
  if (page.status === "invalid") throw appQueryRefusal(page);
  const selected = selectFields(fields, APP_ENTRY_FIELDS);
  return listResponse(
    request,
    page.items.map((entry) => project(entry, selected)),
    page.next &&
      seal(padded(JSON.stringify(page.next)), bound).toString("base64url"),
  );
}

/** One entry of a page of kind list. */
export async function appEntryContent(
  reader: AppReader,
  place: Omit<AppPlace, "blockId">,
  entryId: string,
  personId?: string,
): Promise<Response> {
  const entry = await getAppEntry(reader, place, entryId, personId);
  if (!entry) throw errors.notFound();
  return Response.json(entry);
}

type ViewPlace = AppPlace & { blockId: string };

/** What the view in the block says of its entries in all and by group. */
export async function appViewSummary(
  request: Request,
  reader: AppReader,
  place: ViewPlace,
  personId?: string,
): Promise<Response> {
  const query = parseQuery(appViewSummaryQuerySchema, new URL(request.url));
  const { filter, q } = query;
  const found = await summarizeAppView(reader, place, { filter, q }, personId);
  if (found.status === "not_found") throw errors.notFound();
  if (found.status === "invalid") throw appQueryRefusal(found);
  const { count, summary, groups, moreGroups } = found;
  return formattedResponse(request, { count, summary, groups, moreGroups });
}

/** What the chart in the block draws. */
export async function appViewChart(
  request: Request,
  reader: AppReader,
  place: ViewPlace,
  personId?: string,
): Promise<Response> {
  const query = parseQuery(appViewSummaryQuerySchema, new URL(request.url));
  const { filter, q } = query;
  const found = await readAppChart(reader, place, { filter, q }, personId);
  if (found.status === "not_found") throw errors.notFound();
  if (found.status === "invalid") throw appQueryRefusal(found);
  const { count, amount, groups, secondGroups } = found;
  return formattedResponse(request, { count, amount, groups, secondGroups });
}

/**
 * Changes an entry in the place. The answer that is stored for a repetition names nothing of the entry: the access may
 * be gone by then, so what the app shows is read anew for each answer.
 */
export async function appEntryChange(
  { request, auth, charge }: Omit<ApiContext, "params">,
  place: AppPlace,
  entryId: string,
): Promise<Response> {
  const change = async () => {
    const body = await parseBody(appEntryChangeSchema, request);
    const result = await changeAppEntry(auth.actor, place, entryId, body);
    switch (result.status) {
      case "changed":
        return new Response(null, { status: 204 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account only reads in this app.");
      case "invalid_value":
        throw errors.invalidRequest(result.message, `values.${result.fieldId}`);
      case "conflict":
        throw errors.stateConflict();
    }
  };
  const stored = await runIdempotent(request, auth.actor, change, () =>
    charge(1),
  );
  const found = await getChangedAppEntry(auth.actor, place, entryId);
  if (found.status === "not_found") throw errors.notFound();
  if (stored.status !== 204 && stored.status !== 409) return stored;
  const { entry } = found;
  if (stored.status === 204) return Response.json({ entry });
  throw entry ? errors.stateConflict(entry) : errors.notFound();
}

/** The content of a file of an entry in the place, of a list or of a view. */
export async function appFileContent(
  request: Request,
  reader: AppReader,
  place: AppPlace,
  entryId: string,
  fileId: string,
  personId?: string,
): Promise<Response> {
  const { disposition, purpose } = parseQuery(
    fileContentQuerySchema,
    new URL(request.url),
  );
  const file = await getAppFile(reader, place, entryId, fileId, personId);
  if (!file) throw errors.notFound();
  return fileContentResponse(
    request,
    file,
    `"${file.sha256}"`,
    disposition === "inline",
    purpose === "open" ? fileId : undefined,
  );
}
