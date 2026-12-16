import {
  WORKSPACE_CORE_FIELDS,
  workspaceCursorSchema,
  workspaceListQuerySchema,
} from "@/lib/api/endpoints/zugriff";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listWorkspacesPage } from "@/lib/workspaces";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ request, auth }) => {
  const query = parseQuery(workspaceListQuerySchema, new URL(request.url));
  const fields = selectFields(query.fields, WORKSPACE_CORE_FIELDS);
  const after = query.cursor
    ? decodeCursor(query.cursor, workspaceCursorSchema)
    : null;
  const page = await listWorkspacesPage(auth.actor, {
    limit: query.limit,
    after,
  });
  return listResponse(
    request,
    page.items.map((workspace) => project(workspace, fields)),
    page.next ? encodeCursor(page.next) : null,
  );
});
