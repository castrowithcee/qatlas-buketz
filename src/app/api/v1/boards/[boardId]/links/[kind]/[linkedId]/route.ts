import { apiRoute } from "@/lib/api/route";
import { addHandler, removeHandler } from "@/app/api/v1/links";

export const dynamic = "force-dynamic";

export const PUT = apiRoute({ access: "any" }, addHandler("board"));

export const DELETE = apiRoute({ access: "any" }, removeHandler("board"));
