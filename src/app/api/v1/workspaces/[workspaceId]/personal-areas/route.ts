import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { listPersonal } from "@/lib/personal";
import { toAnswer } from "@/app/api/v1/personal-areas/answer";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { workspaceId } = parseInput(
    workspaceParamsSchema,
    params,
    "parameter",
  );
  const found = await listPersonal(auth.actor, workspaceId);
  if (!found) throw errors.notFound();
  return Response.json({
    data: found.areas.map(toAnswer),
    canOpen: found.canOpen,
  });
});
