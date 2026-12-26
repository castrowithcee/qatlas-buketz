import { ReadableStream as NodeReadableStream } from "node:stream/web";
import {
  deliveryHeaders,
  noteFileOpened,
  parseRange,
  type DownloadableFile,
} from "@/lib/files";

/**
 * The content of a file, or the part of it that the request asks for. `etag` names this content,
 * `openedId` the file, where this counts as opening it.
 */
export async function fileContentResponse(
  request: Request,
  file: Omit<DownloadableFile, "version">,
  etag: string,
  inline: boolean,
  openedId?: string,
): Promise<Response> {
  const ifRange = request.headers.get("if-range");
  // A range of an older version must not be glued to the content of this one.
  const range =
    request.method === "HEAD" || (ifRange !== null && ifRange !== etag)
      ? null
      : parseRange(request.headers.get("range"), file.size);
  if (range === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${file.size}` },
    });
  }
  // HEAD arrives here as well, and nobody would close the content then. Not Readable.toWeb: it
  // throws outside of any handler when the client leaves early.
  const body =
    request.method === "HEAD"
      ? null
      : (NodeReadableStream.from(
          await file.open(range ?? undefined),
        ) as ReadableStream);
  // Players ask for the first two bytes to see whether parts are to be had, and then for many parts.
  if (
    openedId !== undefined &&
    body &&
    (!range || (range.start === 0 && range.end > 1))
  ) {
    noteFileOpened(openedId);
  }
  return new Response(body, {
    status: range ? 206 : 200,
    headers: {
      ...deliveryHeaders(file, inline),
      "Accept-Ranges": "bytes",
      "Content-Length": String(range ? range.end - range.start + 1 : file.size),
      ...(range && {
        "Content-Range": `bytes ${range.start}-${range.end}/${file.size}`,
      }),
      ETag: etag,
    },
  });
}
