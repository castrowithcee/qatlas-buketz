import { baseImportParamsSchema } from "@/lib/api/endpoints/base-imports";
import { errors } from "@/lib/api/errors";
import { parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { discardBaseImport, getBaseImport } from "@/lib/import/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { importId } = parseInput(baseImportParamsSchema, params, "parameter");
  const found = await getBaseImport(auth.actor, importId);
  if (!found) throw errors.notFound();
  return Response.json(found);
});

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(
      baseImportParamsSchema,
      params,
      "parameter",
    );
    const result = await discardBaseImport(
      auth.actor,
      importId,
      requestedVersion(request),
    );
    switch (result.status) {
      case "discarded":
        return new Response(null, { status: 204 });
      case "not_found":
        throw errors.notFound();
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
