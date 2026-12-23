import { downloadResponse } from "@/app/api/v1/projects/[projectId]/export/download";
import { authenticateRequest } from "@/lib/api/auth";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import type { ApiContext } from "@/lib/api/route";
import { exportWorkspace } from "@/lib/export";

/** Nobody knows when a running export ends. */
const RETRY_SECONDS = 30;

/** The download of a workspace as JSON, or with its files as a ZIP. */
export async function answerExport(
  { request, auth, params }: ApiContext,
  { withFiles }: { withFiles: boolean },
): Promise<Response> {
  const { workspaceId } = parseInput(
    workspaceParamsSchema,
    params,
    "parameter",
  );
  const headers = new Headers(request.headers);
  const result = await exportWorkspace(auth.actor, workspaceId, {
    authenticated: async () => (await authenticateRequest(headers)) !== null,
    signal: request.signal,
    withFiles,
  });
  if (result.status === "not_found") throw errors.notFound();
  if (result.status === "busy") {
    throw result.own
      ? errors.rateLimited(
          RETRY_SECONDS,
          { name: "concurrent_exports", value: 1 },
          "Another export of this account is still running.",
        )
      : errors.unavailable(RETRY_SECONDS);
  }
  // Nobody reads the content then.
  if (request.method === "HEAD") await result.chunks.return();
  return downloadResponse(
    request,
    withFiles ? "application/zip" : "application/json",
    result,
  );
}
