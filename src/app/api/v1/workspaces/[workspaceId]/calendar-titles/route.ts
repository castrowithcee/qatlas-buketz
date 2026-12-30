import {
  calendarTitlesChangeSchema,
  workspaceParamsSchema,
} from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  changeCalendarTitles,
  getCalendarTitles,
} from "@/lib/workspaces/calendar-titles";

export const dynamic = "force-dynamic";

const refused = (status: "not_found" | "forbidden" | "totp_required") => {
  if (status === "not_found") return errors.notFound();
  if (status === "totp_required") return errors.totpRequired();
  return errors.forbidden("Only an admin of the workspace may do this.");
};

export const GET = apiRoute({ access: "session" }, async ({ auth, params }) => {
  const { workspaceId } = parseInput(
    workspaceParamsSchema,
    params,
    "parameter",
  );
  const result = await getCalendarTitles(auth.actor, workspaceId);
  if (result.status !== "ok") throw refused(result.status);
  return Response.json({ shown: result.shown, version: result.version });
});

export const PATCH = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { shown, version } = await parseBody(
      calendarTitlesChangeSchema,
      request,
    );
    const result = await changeCalendarTitles(auth.actor, workspaceId, {
      shown,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.setting);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        throw refused(result.status);
    }
  },
);
