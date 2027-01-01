import {
  baseEntryChangeSchema,
  BASE_ENTRY_FIELDS,
  baseEntryParamsSchema,
  baseEntryQuerySchema,
  onlyDescribes,
  toEntryChange,
} from "@/lib/api/endpoints/base-entries";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { parseQuery, project, selectFields } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { baseEntryRefusal } from "@/app/api/v1/bases/answer";
import { throwBaseTrashRefusal } from "@/app/api/v1/bases/trash";
import {
  changeBaseEntry,
  deleteBaseEntry,
  getBase,
  getBaseEntry,
} from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId, entryId } = parseInput(
      baseEntryParamsSchema,
      params,
      "parameter",
    );
    const { fields } = parseQuery(baseEntryQuerySchema, new URL(request.url));
    const entry = await getBaseEntry(auth.actor, baseId, tableId, entryId);
    if (!entry) throw errors.notFound();
    if (fields === undefined) return Response.json(entry);
    const wanted = selectFields(fields, BASE_ENTRY_FIELDS);
    const base = wanted.includes("workspaceId")
      ? await getBase(auth.actor, baseId)
      : null;
    return Response.json(
      project({ ...entry, workspaceId: base?.workspaceId }, wanted),
    );
  },
);

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId, entryId } = parseInput(
      baseEntryParamsSchema,
      params,
      "parameter",
    );
    const body = await parseBody(baseEntryChangeSchema, request);
    const { version, ...change } = toEntryChange(body);
    const mayLackVersion =
      onlyDescribes(body) && !request.headers.has("if-match");
    const result = await changeBaseEntry(auth.actor, baseId, tableId, entryId, {
      ...change,
      version: mayLackVersion ? version : requestedVersion(request, version),
    });
    if (!("entry" in result)) throw baseEntryRefusal(result);
    return Response.json(result.entry);
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId, entryId } = parseInput(
      baseEntryParamsSchema,
      params,
      "parameter",
    );
    const result = await deleteBaseEntry(
      auth.actor,
      baseId,
      tableId,
      entryId,
      requestedVersion(request),
    );
    if (result.status !== "deleted")
      return throwBaseTrashRefusal(result, "edit");
    return Response.json(result.entry);
  },
);
