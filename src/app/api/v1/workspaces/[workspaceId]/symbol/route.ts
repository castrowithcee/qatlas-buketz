import { apiRoute } from "@/lib/api/route";
import { changeHandler, getHandler } from "@/app/api/v1/symbol";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, getHandler("workspace"));

export const PATCH = apiRoute(
  { access: "session" },
  changeHandler("workspace"),
);
