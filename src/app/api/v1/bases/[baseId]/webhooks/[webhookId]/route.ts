import {
  baseWebhookChangeSchema,
  baseWebhookParamsSchema,
} from "@/lib/api/endpoints/base-webhooks";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeBaseWebhook, removeBaseWebhook } from "@/lib/webhooks";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { baseId, webhookId } = parseInput(
      baseWebhookParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      baseWebhookChangeSchema,
      request,
    );
    const result = await changeBaseWebhook(auth.actor, baseId, webhookId, {
      ...change,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.webhook);
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden();
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);

export const DELETE = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { baseId, webhookId } = parseInput(
      baseWebhookParamsSchema,
      params,
      "parameter",
    );
    const result = await removeBaseWebhook(
      auth.actor,
      baseId,
      webhookId,
      requestedVersion(request),
    );
    switch (result.status) {
      case "removed":
        return new Response(null, { status: 204 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden();
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
