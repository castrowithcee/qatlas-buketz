import { apiRoute } from "@/lib/api/route";
import { changeHandler, removeHandler } from "@/app/api/v1/place-groups";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute({ access: "session" }, changeHandler("project"));

export const DELETE = apiRoute({ access: "session" }, removeHandler("project"));
