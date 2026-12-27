import { ReadableStream as NodeReadableStream } from "node:stream/web";
import { errors } from "@/lib/api/errors";
import { auditExport, type AuditedExport } from "@/lib/audit/exports";
import type { Actor } from "@/lib/auth/actor";
import type { Download } from "@/lib/export";
import { contentDisposition } from "@/lib/files";

export const downloadHeaders = (type: string, fileName: string) => ({
  "Content-Type": type,
  "Content-Disposition": contentDisposition("attachment", fileName),
  "X-Content-Type-Options": "nosniff",
});

/**
 * What every export of the team awaits before its answer, once nothing can refuse it any more. HEAD
 * takes nothing along, so it leaves no entry.
 */
export async function auditDownload(
  request: Request,
  actor: Actor,
  exported: AuditedExport,
): Promise<void> {
  if (request.method === "HEAD") return;
  // The right has ended since the export looked it up.
  if (!(await auditExport(actor, exported))) throw errors.notFound();
}

export async function downloadResponse(
  request: Request,
  type: string,
  { fileName, chunks }: Download,
  actor: Actor,
  exported: AuditedExport,
): Promise<Response> {
  await auditDownload(request, actor, exported);
  async function* bytes() {
    for await (const chunk of chunks) {
      yield typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    }
  }
  // HEAD arrives here as well, and nobody would read the content then.
  const body =
    request.method === "HEAD"
      ? null
      : (NodeReadableStream.from(bytes()) as ReadableStream);
  return new Response(body, { headers: downloadHeaders(type, fileName) });
}
