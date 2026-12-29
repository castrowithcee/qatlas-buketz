import { throwCopyRefusal } from "@/app/api/v1/files/copy/refusal";
import {
  chatFileCopySchema,
  chatFileParamsSchema,
} from "@/lib/api/endpoints/chat";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { copyChatFile, prepareChatFileCopy } from "@/lib/chat";
import { discardCopies } from "@/lib/files";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  {
    access: "session",
    prepare: async ({ request, auth, params }) => {
      const at = parseInput(chatFileParamsSchema, params, "parameter");
      const { projectId, teamspaceId, folderId } = await parseBody(
        chatFileCopySchema,
        request,
      );
      const place = projectId
        ? { kind: "project" as const, id: projectId }
        : { kind: "teamspace" as const, id: teamspaceId! };
      const result = await prepareChatFileCopy(auth.actor, {
        ...at,
        target: { ...place, folderId },
      });
      return result.status === "prepared" ? result : throwCopyRefusal(result);
    },
    discard: ({ auth }, { copies }) => discardCopies(auth.actor, copies),
  },
  async ({ auth }, prepared) => {
    const result = await copyChatFile(auth.actor, prepared);
    if (result.status !== "copied") return throwCopyRefusal(result);
    // Without the name, as the answer is kept for a day.
    return Response.json({ id: result.fileId }, { status: 201 });
  },
);
