import { apiRoute } from "@/lib/api/route";
import {
  getImageHandler,
  removeImageHandler,
  setImageHandler,
} from "@/app/api/v1/symbol";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, getImageHandler("teamspace"));

export const PUT = apiRoute(
  { access: "any", idempotent: "upload" },
  setImageHandler("teamspace"),
);

export const DELETE = apiRoute(
  { access: "any" },
  removeImageHandler("teamspace"),
);
