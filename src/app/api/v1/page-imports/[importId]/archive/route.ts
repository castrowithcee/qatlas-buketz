import { answerImportUpload } from "@/app/api/v1/page-imports/upload";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

// The path is excluded in src/proxy.ts, otherwise the body would arrive cut off.
export const POST = apiRoute(
  { access: "any", idempotent: "upload" },
  (context) => answerImportUpload(context, () => null),
);
