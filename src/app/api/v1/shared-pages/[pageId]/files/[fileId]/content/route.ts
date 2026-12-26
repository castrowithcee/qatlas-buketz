import { fileContentResponse } from "@/app/api/v1/files/content-answer";
import { fileContentQuerySchema } from "@/lib/api/endpoints/dateien";
import { sharedFileParamsSchema } from "@/lib/api/endpoints/geteilte-seiten";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { getSharedDownload } from "@/lib/shares";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId, fileId } = parseInput(
      sharedFileParamsSchema,
      params,
      "parameter",
    );
    const { disposition, purpose } = parseQuery(
      fileContentQuerySchema,
      new URL(request.url),
    );
    const file = await getSharedDownload(auth.actor, pageId, fileId);
    if (!file) throw errors.notFound();
    return fileContentResponse(
      request,
      file,
      `"${file.sha256}"`,
      disposition === "inline",
      purpose === "open" ? fileId : undefined,
    );
  },
);
