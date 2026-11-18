import { getAccount } from "@/lib/accounts";
import { apiRoute } from "@/lib/api/route";
import { errors } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth }) => {
  const account = await getAccount(auth.actor);
  if (!account) throw errors.unauthenticated();
  return Response.json(account);
});
