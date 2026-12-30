import { chatRetentionChangeSchema } from "@/lib/api/endpoints/chat";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeChatRetention, getChatRetention } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "session" }, async ({ auth, params }) => {
  const { workspaceId } = parseInput(
    workspaceParamsSchema,
    params,
    "parameter",
  );
  const retention = await getChatRetention(auth.actor, workspaceId);
  if (!retention) throw errors.notFound();
  return Response.json(retention);
});

export const PATCH = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { days, version, confirmed } = await parseBody(
      chatRetentionChangeSchema,
      request,
    );
    const result = await changeChatRetention(auth.actor, workspaceId, {
      days,
      version: requestedVersion(request, version),
      confirmed: confirmed ?? null,
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.retention);
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden(
          "Only an owner may change how long messages are kept.",
        );
      case "totp_required":
        throw errors.totpRequired();
      case "invalid":
        throw errors.invalidRequest("Invalid 'days'.", "days");
      case "confirmation_required":
        throw errors.messagesLost(result.messages);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
