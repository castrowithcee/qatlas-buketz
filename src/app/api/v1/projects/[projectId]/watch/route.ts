import { getWatchHandler, putWatchHandler } from "@/app/api/v1/watch";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, getWatchHandler("project"));
export const PUT = apiRoute({ access: "any" }, putWatchHandler("project"));
