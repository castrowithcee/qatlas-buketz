import { authenticateRequest } from "@/lib/api/auth";
import { changeStreamQuerySchema } from "@/lib/api/endpoints/sync";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { eventStreamResponse } from "@/lib/api/event-stream";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { openChangeStream } from "@/lib/sync/stream";
import { toMessageAnswer } from "../../chat-channels/answer";
import { chatCursor } from "../../chat-channels/cursor";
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
    return eventStreamResponse(result.follow, (event) => {
      if (event.type === "end") {
        return { event: event.type, data: { reason: event.reason } };
      }
      if (event.type === "chat") {
        const { type, channelId, seq, message } = event;
        // Without an id, which is where the changes go on.
        return {
          event: type,
          data: {
            channelId,
            changesCursor: chatCursor("changes", channelId, seq),
            message: message && toMessageAnswer(message),
          },
        };
      }
      if (event.type === "chat_reply") {
        const { type, channelId, threadId, seq, message } = event;
        return {
          event: type,
          data: {
            channelId,
            threadId,
            changesCursor: chatCursor("changes", threadId, seq),
            message: toMessageAnswer(message),
          },
        };
      }
      if (
        event.type === "chat_read" ||
        event.type === "chat_thread" ||
        event.type === "chat_agent"
      ) {
        const { type, ...data } = event;
        return { event: type, data };
      }
      return {
        event: event.type,
        id: changeCursor(workspaceId, event.seq),
        data: event.type === "change" ? event.change : {},
      };
    });
  },
);
