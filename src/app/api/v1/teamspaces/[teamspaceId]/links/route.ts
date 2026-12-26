import { apiRoute } from "@/lib/api/route";
import { listHandler } from "@/app/api/v1/links";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, listHandler("teamspace"));
