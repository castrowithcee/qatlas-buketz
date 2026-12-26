import { errors } from "@/lib/api/errors";
import { apiRoute } from "@/lib/api/route";
import { getInstanceOverview } from "@/lib/instance-overview";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "session" }, async ({ auth }) => {
  const result = await getInstanceOverview(auth.actor);
  switch (result.status) {
    case "forbidden":
      throw errors.forbidden(
        "Only an admin of the instance sees this.",
        "Ask an instance admin.",
      );
    case "totp_required":
      throw errors.totpRequired();
    case "token_not_allowed":
      throw errors.tokenNotAllowed();
  }
  return Response.json({ overview: result.overview });
});
