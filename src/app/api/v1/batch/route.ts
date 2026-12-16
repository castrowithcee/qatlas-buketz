import { runBatch } from "@/lib/api/batch";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any", idempotent: "operations" },
  runBatch,
);
