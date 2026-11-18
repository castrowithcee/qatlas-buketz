import { buildOpenApiDocument } from "@/lib/api/openapi";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

// Behind the same authentication as the rest of /api/v1: the proxy lets this prefix through only
// for handlers that authenticate themselves.
export const GET = apiRoute({ access: "any" }, () =>
  Response.json(buildOpenApiDocument()),
);
