import { apiRoute } from "@/lib/api/route";
import { changeHandler, getHandler } from "@/app/api/v1/symbol";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, getHandler("project"));

export const PATCH = apiRoute({ access: "any" }, changeHandler("project"));
