import {
  WEBHOOK_CORE_FIELDS,
  webhookCreationSchema,
  webhookCursorSchema,
  webhookListQuerySchema,
} from "@/lib/api/endpoints/automatisierung";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { runIdempotent } from "@/lib/api/idempotency";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { createWebhook, listWebhooks, MAX_WEBHOOKS } from "@/lib/webhooks";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const { limit, cursor, fields } = parseQuery(
      webhookListQuerySchema,
      new URL(request.url),
    );
    const page = await listWebhooks(auth.actor, projectId, {
      limit,
      after: cursor ? decodeCursor(cursor, webhookCursorSchema) : null,
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden();
    }
    const selected = selectFields(fields, WEBHOOK_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((webhook) => project(webhook, selected)),
      page.next && encodeCursor(page.next),
    );
  },
);

// Runs once itself: the stored answer must not hold the secret, so it joins the first one afterwards.
export const POST = apiRoute(
  { access: "session", idempotent: "operations" },
  async ({ request, auth, params, charge }) => {
    let secret: string | null = null;
    const create = async () => {
      const { projectId } = parseInput(
        projectParamsSchema,
        params,
        "parameter",
      );
      const body = await parseBody(webhookCreationSchema, request);
      const result = await createWebhook(auth.actor, projectId, body);
      switch (result.status) {
        case "created":
          secret = result.secret;
          return Response.json(
            { ...result.webhook, secret: null },
            { status: 201 },
          );
        case "not_found":
          throw errors.notFound();
        case "forbidden":
          throw errors.forbidden();
        case "invalid":
          throw errors.invalidRequest(result.message, result.field);
        case "limit_reached":
          throw errors.conflict(
            `The project has ${MAX_WEBHOOKS} webhooks already.`,
            undefined,
            "Delete one that is no longer needed.",
          );
      }
    };
    const stored = await runIdempotent(request, auth.actor, create, () =>
      charge(1),
    );
    return secret === null
      ? stored
      : Response.json({ ...(await stored.json()), secret }, { status: 201 });
  },
);
