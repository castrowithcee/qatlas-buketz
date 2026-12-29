import {
  throwChatRefusal,
  toAnswer,
} from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import { placeChatChangeSchema } from "@/lib/api/endpoints/chat";
import { teamspaceParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import type { ApiContext } from "@/lib/api/route";
import {
  getPlaceChat,
  switchPlaceChat,
  type ChatPlace,
  type PlaceChat,
} from "@/lib/chat";

/** The handlers for the channel of a place, shared by the routes of both kinds. */

const placeOf = (
  kind: ChatPlace["kind"],
  params: ApiContext["params"],
): ChatPlace => ({
  kind,
  id:
    kind === "project"
      ? parseInput(projectParamsSchema, params, "parameter").projectId
      : parseInput(teamspaceParamsSchema, params, "parameter").teamspaceId,
});

const answer = ({ channel, ...rest }: PlaceChat) =>
  Response.json({ channel: channel && toAnswer(channel), ...rest });

export const getHandler =
  (kind: ChatPlace["kind"]) =>
  async ({ auth, params }: ApiContext) => {
    const chat = await getPlaceChat(auth.actor, placeOf(kind, params));
    if (!chat) throw errors.notFound();
    return answer(chat);
  };

export const switchHandler =
  (kind: ChatPlace["kind"]) =>
  async ({ request, auth, params }: ApiContext) => {
    const place = placeOf(kind, params);
    const { enabled } = await parseBody(placeChatChangeSchema, request);
    const result = await switchPlaceChat(auth.actor, place, enabled);
    if (result.status !== "switched") return throwChatRefusal(result);
    return answer(result.chat);
  };
