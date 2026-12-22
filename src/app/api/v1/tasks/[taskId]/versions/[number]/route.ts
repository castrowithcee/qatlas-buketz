import { versionParamsSchema } from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getVersion } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { taskId, number } = parseInput(
    versionParamsSchema,
    params,
    "parameter",
  );
  const result = await getVersion(auth.actor, taskId, number);
  switch (result.status) {
    case "ok":
      return Response.json(result.version);
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(
        "The account may not see the versions of this task.",
      );
  }
});
