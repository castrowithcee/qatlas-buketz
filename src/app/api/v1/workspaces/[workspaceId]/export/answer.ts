import { downloadResponse } from "@/app/api/v1/projects/[projectId]/export/download";
import { authenticateRequest } from "@/lib/api/auth";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import type { ApiContext } from "@/lib/api/route";
import type { AuditedExport } from "@/lib/audit/exports";
import type { Actor } from "@/lib/auth/actor";
import { exportWorkspace, type WorkspaceExport } from "@/lib/export";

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
  return answerDownload(
    request,
    withFiles ? "application/zip" : "application/json",
    auth.actor,
    {
      of: withFiles ? "workspace_archive" : "workspace_json",
      id: workspaceId,
    },
    (options) =>
      exportWorkspace(auth.actor, workspaceId, { ...options, withFiles }),
  );
}

/** A download that breaks off when the access ends, with its refusals. */
export async function answerDownload(
  request: Request,
  type: string,
  actor: Actor,
  exported: AuditedExport,
  open: (options: {
    authenticated: () => Promise<boolean>;
    signal: AbortSignal;
  }) => Promise<WorkspaceExport>,
): Promise<Response> {
  const headers = new Headers(request.headers);
  const result = await open({
    authenticated: async () => (await authenticateRequest(headers)) !== null,
    signal: request.signal,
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
  try {
    return await downloadResponse(request, type, result, actor, exported);
  } catch (error) {
    await result.chunks.return();
    throw error;
  }
}
