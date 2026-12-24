import {
  DELIVERY_CORE_FIELDS,
  deliveryCursorSchema,
} from "@/lib/api/endpoints/automatisierung";
import {
  baseDeliveryListQuerySchema,
  baseWebhookParamsSchema,
} from "@/lib/api/endpoints/base-webhooks";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listBaseWebhookDeliveries } from "@/lib/webhooks";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { baseId, webhookId } = parseInput(
      baseWebhookParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields } = parseQuery(
      baseDeliveryListQuerySchema,
      new URL(request.url),
    );
    const page = await listBaseWebhookDeliveries(
      auth.actor,
      baseId,
      webhookId,
      {
        limit,
        after: cursor ? decodeCursor(cursor, deliveryCursorSchema) : null,
      },
    );
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden();
    }
    const selected = selectFields(fields, DELIVERY_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((delivery) => project(delivery, selected)),
      page.next && encodeCursor(page.next),
    );
  },
);
