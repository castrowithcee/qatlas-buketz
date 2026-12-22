import { importParamsSchema } from "@/lib/api/endpoints/uebernahme";
import { errors } from "@/lib/api/errors";
import { parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { discardImport, getImport } from "@/lib/import";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { importId } = parseInput(importParamsSchema, params, "parameter");
  const found = await getImport(auth.actor, importId);
  if (!found) throw errors.notFound();
  return Response.json(found);
});

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(importParamsSchema, params, "parameter");
    const result = await discardImport(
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
