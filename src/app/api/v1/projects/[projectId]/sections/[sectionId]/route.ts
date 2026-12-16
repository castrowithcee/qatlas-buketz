import {
  sectionChangeSchema,
  sectionParamsSchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeSection, removeSection } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId, sectionId } = parseInput(
      sectionParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      sectionChangeSchema,
      request,
    );
    const result = await changeSection(auth.actor, projectId, sectionId, {
      ...change,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.section);
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not edit in this project.");
      case "invalid_name":
        throw errors.invalidRequest("The name is empty or too long.", "name");
      case "invalid_after":
        throw errors.invalidRequest(
          "Not another section of this project.",
          "after",
        );
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId, sectionId } = parseInput(
      sectionParamsSchema,
      params,
      "parameter",
    );
    const result = await removeSection(
      auth.actor,
      projectId,
      sectionId,
      requestedVersion(request),
    );
    switch (result.status) {
      case "removed":
        return new Response(null, { status: 204 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not edit in this project.");
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
