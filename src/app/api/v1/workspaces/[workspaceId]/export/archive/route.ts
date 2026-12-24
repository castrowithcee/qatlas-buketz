import { apiRoute } from "@/lib/api/route";
import { answerExport } from "../answer";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) =>
  answerExport(context, { withFiles: true }),
);
