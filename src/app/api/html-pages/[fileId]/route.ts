import { ReadableStream as NodeReadableStream } from "node:stream/web";
import { fileContentResponse } from "@/app/api/v1/files/content-answer";
import { getSessionActor } from "@/lib/auth/access";
import { readAuthEnv } from "@/lib/auth/config";
import {
  getDownload,
  htmlPageHeaders,
  isHtmlName,
  withoutConnections,
} from "@/lib/files";
import { StorageNotFoundError } from "@/lib/storage";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const refused = (error: string, status: number) =>
  Response.json({ error }, { status, headers: NO_STORE });

/** Only a frame in a page of the app: opened by itself, the file would stand under the address of the app. */
const isFramed = ({ method, headers }: Request) =>
  method === "GET" &&
  headers.get("sec-fetch-dest") === "iframe" &&
  headers.get("sec-fetch-site") === "same-origin";

/**
 * An HTML file as a page without scripts and without the network, see src/lib/files/html.ts. Each
 * request is checked anew. Everybody but a frame of the app gets the same download as anywhere else.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ fileId: string }> },
): Promise<Response> {
  const actor = await getSessionActor(request.headers);
  if (!actor) return refused("unauthorized", 401);
  const { fileId } = await params;
  const download = await getDownload(actor, fileId);
  if (download.status === "not_found") return refused("not_found", 404);
  if (download.status === "blocked") return refused("file_blocked", 403);
  const { file } = download;
  try {
    if (
      isFramed(request) &&
      isHtmlName(file) &&
      file.scanStatus !== "pending"
    ) {
      // Not counted as opened: whoever shows the frame has read the source before.
      return new Response(
        NodeReadableStream.from(
          withoutConnections(await file.open()),
        ) as ReadableStream,
        {
          headers: htmlPageHeaders(file.name, readAuthEnv().publicUrl.origin),
        },
      );
    }
    const response = await fileContentResponse(
      request,
      file,
      `"${file.version}"`,
      false,
      fileId,
    );
    response.headers.set("Cache-Control", NO_STORE["Cache-Control"]);
    return response;
  } catch (error) {
    if (error instanceof StorageNotFoundError) return refused("not_found", 404);
    throw error;
  }
}
