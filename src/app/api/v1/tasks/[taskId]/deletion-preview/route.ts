import { taskParamsSchema } from "@/lib/api/endpoints/aufgaben";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { previewDeletion } from "@/lib/tasks";
import { refuseDeletion } from "../deletion-refusal";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { taskId } = parseInput(taskParamsSchema, params, "parameter");
  const preview = await previewDeletion(auth.actor, taskId);
  if (preview.status !== "ok") return refuseDeletion(preview);
  return Response.json({ subtasks: preview.subtasks });
});
