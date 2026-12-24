import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { openPersonal } from "@/lib/personal";
import { toAnswer } from "@/app/api/v1/personal-areas/answer";

export const dynamic = "force-dynamic";

export const PUT = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { workspaceId } = parseInput(
    workspaceParamsSchema,
    params,
    "parameter",
  );
  const result = await openPersonal(auth.actor, workspaceId);
  if (result.status === "not_found") throw errors.notFound();
  if (result.status === "forbidden") {
    throw errors.forbidden(
      "The account has no personal area in this workspace and may not open one.",
    );
  }
  return Response.json(toAnswer(result.personal));
});
