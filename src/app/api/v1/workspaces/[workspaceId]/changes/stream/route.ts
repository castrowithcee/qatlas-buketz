import { authenticateRequest } from "@/lib/api/auth";
import { changeStreamQuerySchema } from "@/lib/api/endpoints/sync";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { eventStreamResponse } from "@/lib/api/event-stream";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { openChangeStream } from "@/lib/sync/stream";
import { changeCursor, readChangeCursor } from "../cursor";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(changeStreamQuerySchema, new URL(request.url));
    // The header goes first: a browser reconnects with the address it started with.
    const lastEventId = request.headers.get("last-event-id");
    const after = lastEventId
      ? readChangeCursor(lastEventId, workspaceId, "Last-Event-ID")
      : query.after === undefined
        ? null
        : readChangeCursor(query.after, workspaceId, "after");
    const headers = new Headers(request.headers);
    const result = await openChangeStream(auth.actor, workspaceId, {
      after,
      authenticated: async () => (await authenticateRequest(headers)) !== null,
    });
    if (result.status !== "ok") throw errors.notFound();
    return eventStreamResponse(result.follow, (event) =>
      event.type === "end"
        ? { event: event.type, data: { reason: event.reason } }
        : {
            event: event.type,
            id: changeCursor(workspaceId, event.seq),
            data: event.type === "change" ? event.change : {},
          },
    );
  },
);
