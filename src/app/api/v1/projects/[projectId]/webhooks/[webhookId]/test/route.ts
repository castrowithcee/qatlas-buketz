import { webhookParamsSchema } from "@/lib/api/endpoints/automatisierung";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { testWebhook } from "@/lib/webhooks";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "session" },
  async ({ auth, params }) => {
    const { projectId, webhookId } = parseInput(
      webhookParamsSchema,
      params,
      "parameter",
    );
    const result = await testWebhook(auth.actor, projectId, webhookId);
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
