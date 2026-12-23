import { groupMemberParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwGroupRefusal } from "@/app/api/v1/workspaces/[workspaceId]/groups/answer";
import { removeGroupMember } from "@/lib/groups";

export const dynamic = "force-dynamic";

export const DELETE = apiRoute(
  { access: "session" },
  async ({ auth, params }) => {
    const { workspaceId, groupId, accountId } = parseInput(
      groupMemberParamsSchema,
      params,
      "parameter",
    );
    const result = await removeGroupMember(
      auth.actor,
      workspaceId,
      groupId,
      accountId,
    );
    if (result.status !== "removed") return throwGroupRefusal(result);
    return new Response(null, { status: 204 });
  },
);
