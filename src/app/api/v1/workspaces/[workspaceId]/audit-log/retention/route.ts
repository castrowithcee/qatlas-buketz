import { auditRetentionChangeSchema } from "@/lib/api/endpoints/protokoll";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeAuditRetention, getAuditRetention } from "@/lib/audit/retention";
import { throwAuditRefusal } from "../refusal";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { workspaceId } = parseInput(
    workspaceParamsSchema,
    params,
    "parameter",
  );
  const result = await getAuditRetention(auth.actor, workspaceId);
  if (result.status !== "ok") return throwAuditRefusal(result.status);
  return Response.json({ months: result.months, version: result.version });
});

export const PATCH = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { months, version, confirmed } = await parseBody(
      auditRetentionChangeSchema,
      request,
    );
    const result = await changeAuditRetention(auth.actor, workspaceId, {
      months,
      version: requestedVersion(request, version),
      confirmed: confirmed ?? null,
    });
    switch (result.status) {
      case "changed":
        return Response.json({
          months: result.months,
          version: result.version,
        });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden(
          "Only an owner may change how long the audit log is kept.",
        );
      case "totp_required":
        throw errors.totpRequired();
      case "invalid":
        throw errors.invalidRequest("Invalid 'months'.", "months");
      case "confirmation_required":
        throw errors.confirmationRequired(result.lines);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
