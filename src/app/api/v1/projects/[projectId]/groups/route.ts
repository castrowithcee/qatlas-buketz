import { apiRoute } from "@/lib/api/route";
import { addHandler, listHandler } from "@/app/api/v1/place-groups";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, listHandler("project"));

export const POST = apiRoute({ access: "session" }, addHandler("project"));
