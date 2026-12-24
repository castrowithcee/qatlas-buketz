import { apiRoute } from "@/lib/api/route";
import { answerPreview } from "@/app/api/v1/boards/preview";
import { previewBoardRestoration } from "@/lib/boards";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) =>
  answerPreview(context, previewBoardRestoration),
);
