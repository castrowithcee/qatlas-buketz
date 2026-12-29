import { createHash } from "node:crypto";
import { instructionsQuerySchema } from "@/lib/api/endpoints/agentenarbeit";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listApplyingInstructions } from "@/lib/instructions";

export const dynamic = "force-dynamic";

const PRECEDENCE =
  "All of these instructions apply together. Where two contradict each other, the more specific one counts: those of the agent before those of a project, those of a project before those of its workspace. Those of a workspace or project apply only to work in it.";
const NEXT =
  "Name the projects you work in to get theirs: GET /api/v1/me/instructions?project=<id>,<id>. The answers of /api/v1/next-task and /api/v1/projects/<id> tell which there are and in which version.";

/** Whether the client holds this answer already. The weak form of a tag names the same one here. */
const isHeld = (request: Request, etag: string) =>
  (request.headers.get("if-none-match") ?? "")
    .split(",")
    .some((held) => held.trim().replace(/^W\//, "") === etag);

export const GET = apiRoute({ access: "any" }, async ({ request, auth }) => {
  const { project, workspace } = parseQuery(
    instructionsQuerySchema,
    new URL(request.url),
  );
  const body = JSON.stringify({
    precedence: PRECEDENCE,
    next: NEXT,
    instructions: await listApplyingInstructions(auth.actor, {
      projects: project,
      workspaces: workspace,
    }),
  });
  // Of the whole answer: it also changes with a right, a name and the agent.
  const etag = `"${createHash("sha256").update(body).digest("base64url")}"`;
  return isHeld(request, etag)
    ? new Response(null, { status: 304, headers: { ETag: etag } })
    : new Response(body, {
        headers: { "Content-Type": "application/json", ETag: etag },
      });
});
