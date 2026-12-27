import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getExternalAccess } from "@/lib/workspaces/external-access";
import { getWorkspaceUsage } from "@/lib/workspaces/usage";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { workspaceId } = parseInput(
    workspaceParamsSchema,
    params,
    "parameter",
  );
  const result = await getWorkspaceUsage(auth.actor, workspaceId);
  switch (result.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(
        "The account may not see the usage of the workspace.",
      );
    case "totp_required":
      throw errors.totpRequired();
  }
  const external = await getExternalAccess(auth.actor, workspaceId);
  // Rights taken away in between.
  if (external.status !== "ok") throw errors.notFound();
  const { externalAccounts, publicLinks, openInvitations } = external.access;
  return Response.json({
    usage: result.usage,
    externalAccess: {
      externalAccounts,
      publicLinks: publicLinks.length,
      openInvitations,
    },
  });
});
