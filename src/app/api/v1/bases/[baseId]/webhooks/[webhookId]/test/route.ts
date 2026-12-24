import { baseWebhookParamsSchema } from "@/lib/api/endpoints/base-webhooks";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { testBaseWebhook } from "@/lib/webhooks";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "session" },
  async ({ auth, params }) => {
    const { baseId, webhookId } = parseInput(
      baseWebhookParamsSchema,
      params,
      "parameter",
    );
    const result = await testBaseWebhook(auth.actor, baseId, webhookId);
    switch (result.status) {
      case "requested":
        return Response.json(result.delivery, { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden();
    }
  },
);
