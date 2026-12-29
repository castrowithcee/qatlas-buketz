import { getAccount } from "@/lib/accounts";
import { apiRoute } from "@/lib/api/route";
import { errors } from "@/lib/api/errors";
import { getActingToken } from "@/lib/tokens";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth }) => {
  const account = await getAccount(auth.actor);
  const token = await getActingToken(auth.actor);
  if (!account || (auth.via === "token" && !token)) {
    throw errors.unauthenticated();
  }
  if (!token) return Response.json({ ...account, token, agent: null });
  const { agent, ...called } = token;
  return Response.json({ ...account, token: called, agent });
});
