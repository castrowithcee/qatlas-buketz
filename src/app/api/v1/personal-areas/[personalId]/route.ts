import { personalParamsSchema } from "@/lib/api/endpoints/persoenlich";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getPersonal } from "@/lib/personal";
import { toAnswer } from "@/app/api/v1/personal-areas/answer";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { personalId } = parseInput(personalParamsSchema, params, "parameter");
  const personal = await getPersonal(auth.actor, personalId);
  if (!personal) throw errors.notFound();
  return Response.json(toAnswer(personal));
});
