import { answerImportUpload } from "@/app/api/v1/page-imports/upload";
import { pageImportFileQuerySchema } from "@/lib/api/endpoints/seitenimport";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

// The path is excluded in src/proxy.ts, otherwise the body would arrive cut off.
export const POST = apiRoute(
  { access: "any", idempotent: "upload" },
  (context) =>
    answerImportUpload(
      context,
      () =>
        parseQuery(pageImportFileQuerySchema, new URL(context.request.url))
          .path,
    ),
);
