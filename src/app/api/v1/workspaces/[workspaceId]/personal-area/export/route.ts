import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute, type ApiContext } from "@/lib/api/route";
import {
  discardPersonalExport,
  getPersonalExport,
  startPersonalExport,
} from "@/lib/export";

export const dynamic = "force-dynamic";

const workspaceOf = ({ params }: ApiContext) =>
  parseInput(workspaceParamsSchema, params, "parameter").workspaceId;

export const GET = apiRoute({ access: "any" }, async (context) => {
  const found = await getPersonalExport(
    context.auth.actor,
    workspaceOf(context),
  );
  if (!found) throw errors.notFound();
  return Response.json(found);
});

export const POST = apiRoute({ access: "any" }, async (context) => {
  const result = await startPersonalExport(
    context.auth.actor,
    workspaceOf(context),
  );
  if (result.status === "not_found") throw errors.notFound();
  if (result.status === "running") {
    throw errors.conflict(
      "An export of the personal area is still being made.",
      undefined,
      "Wait until it is ready, or discard it and start a new one.",
    );
  }
  return Response.json(result.export, { status: 201 });
});

export const DELETE = apiRoute({ access: "any" }, async (context) => {
  if (
    !(await discardPersonalExport(context.auth.actor, workspaceOf(context)))
  ) {
    throw errors.notFound();
  }
  return new Response(null, { status: 204 });
});
