import {
  PAGE_CORE_FIELDS,
  pageCreationSchema,
  pageListQuerySchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  positionCursorSchema,
  selectFields,
} from "@/lib/api/query";
import type { ApiContext } from "@/lib/api/route";
import {
  createPage,
  listPages,
  prepareNewContent,
  type NewContent,
  type PageField,
  type PagePlace,
  type PlaceMovePreview,
} from "@/lib/pages";
import type { PlaceReader } from "@/lib/places/target";
import type { EndingShares } from "@/lib/shares";
import { converting, reportNotes, throwContentRefusal } from "./content-answer";
import { filesPreviewAnswer } from "./files-answer";
import { throwPageRefusal } from "./refusal";

/** The list and the creation of the pages of a project, teamspace or personal area. */
export async function listPlacePages(
  { request, auth }: ApiContext,
  place: PagePlace,
): Promise<Response> {
  const query = parseQuery(pageListQuerySchema, new URL(request.url));
  const result = await listPages(auth.actor, place, {
    parentId: query.parent,
    labels: query.label,
    types: query.type,
    limit: query.limit,
    after: query.cursor
      ? decodeCursor(query.cursor, positionCursorSchema)
      : null,
    fields: selectFields(query.fields, PAGE_CORE_FIELDS) as PageField[],
  });
  if (result.status === "not_found") throw errors.notFound();
  if (result.status === "unknown_parent") {
    throw errors.invalidRequest("Not a page of this place.", "parent");
  }
  return listResponse(
    request,
    result.items,
    result.next ? encodeCursor(result.next) : null,
  );
}

type PageCreation = Parameters<typeof createPage>[2] & { content: NewContent };

/** Reads the request of a creation and converts its content. */
export async function preparePlacePage(
  { request, auth }: ApiContext,
  place: PagePlace,
): Promise<PageCreation> {
  const { content, ...page } = await parseBody(pageCreationSchema, request);
  const result = await converting(
    prepareNewContent(auth.actor, place, content),
  );
  return result.status === "prepared"
    ? { ...page, content: result.content }
    : throwContentRefusal(result);
}

export async function createPlacePage(
  { auth }: ApiContext,
  place: PagePlace,
  page: PageCreation,
): Promise<Response> {
  const result = await createPage(auth.actor, place, page);
  if (result.status === "unknown_target") return throwContentRefusal(result);
  if (result.status !== "created") return throwPageRefusal(result);
  return Response.json(
    { ...result.page, ...reportNotes(page.content) },
    { status: 201 },
  );
}

/** The place named by a body or query that holds one of the three ids; undefined without one. */
export function namedPlace({
  projectId,
  teamspaceId,
  personalId,
}: {
  projectId?: string;
  teamspaceId?: string;
  personalId?: string;
}): PagePlace | undefined {
  if (projectId) return { kind: "project", id: projectId };
  if (teamspaceId) return { kind: "teamspace", id: teamspaceId };
  return personalId ? { kind: "personal", id: personalId } : undefined;
}

export const readerAnswer = ({ roleName, ...reader }: PlaceReader) => ({
  ...reader,
  role: roleName,
});

export const endingSharesAnswer = ({ total, shares }: EndingShares) => ({
  total,
  shares: shares.map(({ page, holder, role, subpages }) => ({
    page,
    kind: holder.kind,
    id: holder.kind === "invitation" ? null : holder.id,
    name: holder.kind === "invitation" ? holder.email : holder.name,
    role: role.name,
    subpages,
  })),
});

/** What a move or a restoration of pages would do. */
export const placePreviewAnswer = (
  preview: Omit<
    Extract<PlaceMovePreview, { status: "ok" }>,
    "status" | "losesAccess"
  >,
) => ({
  pages: preview.pages,
  newReaders: preview.newReaders.map(readerAnswer),
  losingReaders: preview.losingReaders.map(readerAnswer),
  newHistoryReaders: preview.newHistoryReaders.map(readerAnswer),
  files: filesPreviewAnswer(preview.files),
  endingShares: endingSharesAnswer(preview.endingShares),
  publicChange: preview.publicChange,
  unselectableFields: preview.unselectableFields,
});
