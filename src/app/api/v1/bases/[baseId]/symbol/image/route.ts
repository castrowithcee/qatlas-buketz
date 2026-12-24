import { apiRoute } from "@/lib/api/route";
import {
  getImageHandler,
  removeImageHandler,
  setImageHandler,
} from "@/app/api/v1/symbol";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, getImageHandler("base"));

export const PUT = apiRoute(
  { access: "any", idempotent: "upload" },
  setImageHandler("base"),
);

export const DELETE = apiRoute({ access: "any" }, removeImageHandler("base"));
