import { apiRoute } from "@/lib/api/route";
import { addHandler, listHandler } from "@/app/api/v1/place-groups";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, listHandler("teamspace"));

export const POST = apiRoute({ access: "session" }, addHandler("teamspace"));
