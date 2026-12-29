import { getHandler, switchHandler } from "@/app/api/v1/place-chat";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "session" }, getHandler("teamspace"));

export const PUT = apiRoute({ access: "session" }, switchHandler("teamspace"));
