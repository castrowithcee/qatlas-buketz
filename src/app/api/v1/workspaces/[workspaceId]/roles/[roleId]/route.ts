import { roleParamsSchema } from "@/lib/api/endpoints/rollen";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { toAnswer } from "@/app/api/v1/workspaces/[workspaceId]/roles/answer";
import { getRole } from "@/lib/roles";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { workspaceId, roleId } = parseInput(
    roleParamsSchema,
    params,
    "parameter",
  );
  const role = await getRole(auth.actor, workspaceId, roleId);
  if (!role) throw errors.notFound();
  return Response.json(toAnswer(role));
});
