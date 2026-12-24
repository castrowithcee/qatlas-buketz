import {
  workspaceChangeSchema,
  workspaceParamsSchema,
} from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { renameWorkspace } from "@/lib/workspaces/rename";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { name, version } = await parseBody(workspaceChangeSchema, request);
    const result = await renameWorkspace(auth.actor, workspaceId, {
      name,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.workspace);
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("Only an owner may rename the workspace.");
      case "totp_required":
        throw errors.totpRequired();
      case "invalid_name":
        throw errors.invalidRequest(
          "The name is empty, too long or holds control characters.",
          "name",
        );
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
