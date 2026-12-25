import {
  DISPENSABLE_FILE_FIELDS,
  dispensableCursorSchema,
  dispensableQuerySchema,
} from "@/lib/api/endpoints/dateiaufraeumen";
import { FILE_USAGE_FIELDS } from "@/lib/api/endpoints/dateien";
import { errors } from "@/lib/api/errors";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import type { ApiContext } from "@/lib/api/route";
import { listDispensableFiles, type DispensableFile } from "@/lib/files";

const USE_FIELDS = [...FILE_USAGE_FIELDS, "reason"];
/** The symbol of an object is not part of the API. */
export const withoutSymbols = ({
  items,
  ...uses
}: DispensableFile["uses"]) => ({
  ...uses,
  items: items.map((item) => project(item, USE_FIELDS)),
});

/** The same for a workspace and each kind of place. */
export async function listCleanup(
  { request, auth }: ApiContext,
  scope: Parameters<typeof listDispensableFiles>[1],
): Promise<Response> {
  const { list, limit, cursor, fields } = parseQuery(
    dispensableQuerySchema,
    new URL(request.url),
  );
  const found = await listDispensableFiles(auth.actor, scope, {
    list,
    limit,
    after: cursor ? decodeCursor(cursor, dispensableCursorSchema) : null,
  });
  switch (found.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(
        scope.kind === "workspace"
          ? "The account is no owner of the workspace."
          : "The account does not manage this place.",
      );
  }
  const selected = selectFields(fields, DISPENSABLE_FILE_FIELDS);
  return listResponse(
    request,
    found.items.map((file) =>
      project({ ...file, uses: withoutSymbols(file.uses) }, selected),
    ),
    found.next && encodeCursor(found.next),
    {
      opensSince: found.opensSince,
      ...(found.total && { total: found.total }),
    },
  );
}
