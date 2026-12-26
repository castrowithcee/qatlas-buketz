import {
  fileContentQuerySchema,
  fileParamsSchema,
} from "@/lib/api/endpoints/dateien";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { fileContentResponse } from "@/app/api/v1/files/content-answer";
import { getDownload } from "@/lib/files";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { fileId } = parseInput(fileParamsSchema, params, "parameter");
    const { disposition, purpose } = parseQuery(
      fileContentQuerySchema,
      new URL(request.url),
    );
    const download = await getDownload(auth.actor, fileId);
    if (download.status === "not_found") throw errors.notFound();
    if (download.status === "blocked")
      throw errors.fileBlocked(download.threat);
    const { file } = download;
    return fileContentResponse(
      request,
      file,
      `"${file.version}"`,
      disposition === "inline",
      purpose === "open" ? fileId : undefined,
    );
  },
);
