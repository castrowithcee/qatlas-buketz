import { errors } from "@/lib/api/errors";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

// Unknown paths and methods under /api/v1: authenticated like everything else here, then a 404 in
// the error format. Without this the framework would answer with an empty 404.
const notFound = apiRoute({ access: "any", idempotent: false }, () => {
  throw errors.notFound("There is no such endpoint.");
});

export const GET = notFound;
export const POST = notFound;
export const PUT = notFound;
export const PATCH = notFound;
export const DELETE = notFound;
