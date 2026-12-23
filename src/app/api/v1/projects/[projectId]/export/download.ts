import { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { Download } from "@/lib/export";
import { contentDisposition } from "@/lib/files";

export const downloadHeaders = (type: string, fileName: string) => ({
  "Content-Type": type,
  "Content-Disposition": contentDisposition("attachment", fileName),
  "X-Content-Type-Options": "nosniff",
});

export function downloadResponse(
  request: Request,
  type: string,
  { fileName, chunks }: Download,
): Response {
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
