import { apiRoute } from "@/lib/api/route";
import {
  getImageHandler,
  removeImageHandler,
  setImageHandler,
} from "@/app/api/v1/symbol";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, getImageHandler("workspace"));

export const PUT = apiRoute(
  { access: "session", idempotent: "upload" },
  setImageHandler("workspace"),
);

export const DELETE = apiRoute(
  { access: "session" },
  removeImageHandler("workspace"),
);
