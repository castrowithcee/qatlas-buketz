import {
  PLACE_TRASH_FIELDS,
  placeRestorationSchema,
  placeTrashCursorSchema,
  placeTrashListQuerySchema,
} from "@/lib/api/endpoints/ortspapierkorb";
import { errors } from "@/lib/api/errors";
import { parseBody, requestedVersion } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import type { ApiContext } from "@/lib/api/route";
import type { TeamPlaceKind } from "@/lib/permissions";
import {
  deletePlace,
  listTrashedPlaces,
  previewPlaceDeletion,
  restorePlace,
  type DeletePlaceResult,
  type RestorePlaceResult,
} from "@/lib/places";

/** The trash for places, the same for every kind of place. */

function throwRefusal(
  kind: TeamPlaceKind,
  refusal:
    | Exclude<DeletePlaceResult, { status: "deleted" }>
    | Exclude<RestorePlaceResult, { status: "restored" }>,
): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(`The account may not manage this ${kind}.`);
    case "locked":
    case "restricted":
      throw errors.baseProtected(refusal.status);
    case "version_conflict":
      throw errors.versionConflict(refusal.currentVersion);
  }
}

export async function answerPlaceDeletion(
  { request, auth }: ApiContext,
  kind: TeamPlaceKind,
  id: string,
): Promise<Response> {
  const result = await deletePlace(
    kind,
    auth.actor,
    id,
    requestedVersion(request),
  );
  if (result.status !== "deleted") return throwRefusal(kind, result);
  return Response.json(result.place);
}

export async function answerPlaceDeletionPreview(
  { auth }: ApiContext,
  kind: TeamPlaceKind,
  id: string,
): Promise<Response> {
  const { status, ...preview } = await previewPlaceDeletion(
    kind,
    auth.actor,
    id,
  );
  if (status !== "ok") return throwRefusal(kind, { status });
  return Response.json(preview);
}

export async function answerPlaceRestoration(
  { request, auth }: ApiContext,
  kind: TeamPlaceKind,
  id: string,
): Promise<Response> {
  const { version } = await parseBody(placeRestorationSchema, request);
  const result = await restorePlace(
    kind,
    auth.actor,
    id,
    requestedVersion(request, version),
  );
  if (result.status !== "restored") return throwRefusal(kind, result);
  return Response.json(result.place);
}

export async function listPlaceTrash(
  { request, auth }: ApiContext,
  workspaceId: string,
): Promise<Response> {
  const { limit, cursor, fields } = parseQuery(
    placeTrashListQuerySchema,
    new URL(request.url),
  );
  const page = await listTrashedPlaces(auth.actor, workspaceId, {
    limit,
    after: cursor ? decodeCursor(cursor, placeTrashCursorSchema) : null,
  });
  if (!page) throw errors.notFound();
  const selected = selectFields(fields, PLACE_TRASH_FIELDS);
  return listResponse(
    request,
    page.items.map((item) => project(item, selected)),
    page.next && encodeCursor(page.next),
  );
}
