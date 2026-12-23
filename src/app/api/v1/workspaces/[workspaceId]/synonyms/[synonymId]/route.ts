import {
  synonymChangeSchema,
  synonymParamsSchema,
} from "@/lib/api/endpoints/suche";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeSynonym, deleteSynonym } from "@/lib/search";
import { throwRefusal } from "../refusal";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, synonymId } = parseInput(
      synonymParamsSchema,
      params,
      "parameter",
    );
    const { version, terms } = await parseBody(synonymChangeSchema, request);
    const result = await changeSynonym(auth.actor, workspaceId, synonymId, {
      terms,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.synonym);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return throwRefusal(result.status);
    }
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, synonymId } = parseInput(
      synonymParamsSchema,
      params,
      "parameter",
    );
    const result = await deleteSynonym(
      auth.actor,
      workspaceId,
      synonymId,
      requestedVersion(request),
    );
    switch (result.status) {
      case "deleted":
        return new Response(null, { status: 204 });
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return throwRefusal(result.status);
    }
  },
);
