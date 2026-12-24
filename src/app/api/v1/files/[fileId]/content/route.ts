import { ReadableStream as NodeReadableStream } from "node:stream/web";
import {
  fileContentQuerySchema,
  fileParamsSchema,
} from "@/lib/api/endpoints/dateien";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { deliveryHeaders, getDownload, parseRange } from "@/lib/files";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { fileId } = parseInput(fileParamsSchema, params, "parameter");
    const { disposition } = parseQuery(
      fileContentQuerySchema,
      new URL(request.url),
    );
    const download = await getDownload(auth.actor, fileId);
    if (download.status === "not_found") throw errors.notFound();
    if (download.status === "blocked")
      throw errors.fileBlocked(download.threat);
    const { file } = download;
    const etag = `"${file.version}"`;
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
    return new Response(body, {
      status: range ? 206 : 200,
      headers: {
        ...deliveryHeaders(file, disposition === "inline"),
        "Accept-Ranges": "bytes",
        "Content-Length": String(
          range ? range.end - range.start + 1 : file.size,
        ),
        ...(range && {
          "Content-Range": `bytes ${range.start}-${range.end}/${file.size}`,
        }),
        ETag: etag,
      },
    });
  },
);
