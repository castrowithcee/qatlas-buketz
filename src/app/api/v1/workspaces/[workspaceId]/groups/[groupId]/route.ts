import {
  groupChangeSchema,
  groupParamsSchema,
} from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  throwGroupRefusal,
  toAnswer,
} from "@/app/api/v1/workspaces/[workspaceId]/groups/answer";
import { changeGroup, deleteGroup, getGroup } from "@/lib/groups";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { workspaceId, groupId } = parseInput(
    groupParamsSchema,
    params,
    "parameter",
  );
  const group = await getGroup(auth.actor, workspaceId, groupId);
  if (!group) throw errors.notFound();
  return Response.json(toAnswer(group));
});

export const PATCH = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, groupId } = parseInput(
      groupParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(groupChangeSchema, request);
    const result = await changeGroup(auth.actor, workspaceId, groupId, {
      ...change,
      version: requestedVersion(request, version),
    });
    if (result.status !== "changed") return throwGroupRefusal(result);
    return Response.json(toAnswer(result.group));
  },
);

export const DELETE = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, groupId } = parseInput(
      groupParamsSchema,
      params,
      "parameter",
    );
    const result = await deleteGroup(
      auth.actor,
      workspaceId,
      groupId,
      requestedVersion(request),
    );
    if (result.status !== "deleted") return throwGroupRefusal(result);
    return new Response(null, { status: 204 });
  },
);
