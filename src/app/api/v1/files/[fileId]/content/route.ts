import { ReadableStream as NodeReadableStream } from "node:stream/web";
import {
  fileContentQuerySchema,
  fileParamsSchema,
} from "@/lib/api/endpoints/dateien";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { deliveryHeaders, getDownload } from "@/lib/files";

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
    // HEAD arrives here as well, and nobody would close the content then. Not Readable.toWeb: it
    // throws outside of any handler when the client leaves early.
    const body =
      request.method === "HEAD"
        ? null
        : (NodeReadableStream.from(await file.open()) as ReadableStream);
    return new Response(body, {
      headers: {
        ...deliveryHeaders(file, disposition === "inline"),
        ETag: `"${file.version}"`,
      },
    });
  },
);
