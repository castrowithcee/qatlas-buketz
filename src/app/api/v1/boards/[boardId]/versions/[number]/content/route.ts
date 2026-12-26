import { apiRoute } from "@/lib/api/route";
import { fileAnswer } from "@/app/api/v1/boards/content-answer";
import { answerVersion } from "@/app/api/v1/boards/version-answer";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) =>
  answerVersion(context, fileAnswer),
);
