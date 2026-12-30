import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { clientHasPlacePermission } from "@/lib/permissions";
import { lockPlace } from "@/lib/places";
import {
  CHANNEL_COLUMNS,
  CHANNEL_TABLES,
  fixedMembers,
  recordChannel,
  seesChat,
  selectChannel,
  UUID,
  type ChatChannel,
} from "./shared";

/**
 * The channel of a project or teamspace. It has no members: whoever sees the place reads it, whoever may comment there
 * writes, whoever manages the place manages it, and it is archived, deleted and restored with the
 * place. The database asks for the rights in the place each time and tells of the channel whatever is
 * told of the place, see app.follow_place_in_chat. A place in a personal area has none.
 */

export type ChatPlace = { kind: "project" | "teamspace"; id: string };

export type PlaceChat = {
  /** Null without one and while it is switched off. */
  channel: ChatChannel | null;
  /** The channel that switching on would bring back with its messages. Null for whoever does not manage the place. */
  switchedOff: { id: string; name: string } | null;
  /** Whether the actor may switch it on, unless the place is archived, and off. */
  canSwitch: boolean;
};

async function selectPlace(client: PoolClient, { kind, id }: ChatPlace) {
  const may = (permission: "project.view" | "project.manage") =>
    clientHasPlacePermission(client, kind, id, permission);
  if (!(await may("project.view"))) return null;
  const { rows } = await client.query<{
    workspaceId: string;
    isPrivate: boolean;
    archived: boolean;
  }>(
    `SELECT pl.workspace_id AS "workspaceId", pl.area_id IS NOT NULL AS "isPrivate",
            COALESCE(p.archived_at, t.archived_at) IS NOT NULL AS archived
       FROM place pl LEFT JOIN project p ON p.id = pl.id LEFT JOIN teamspace t ON t.id = pl.id
      WHERE pl.id = $1`,
    [id],
  );
  return { ...rows[0]!, manages: await may("project.manage") };
}
type Place = NonNullable<Awaited<ReturnType<typeof selectPlace>>>;

async function selectPlaceChat(
  client: PoolClient,
  placeId: string,
  { workspaceId, isPrivate, manages }: Place,
): Promise<PlaceChat> {
  const found = await client.query<ChatChannel>(
    `SELECT ${CHANNEL_COLUMNS} FROM ${CHANNEL_TABLES} WHERE c.workspace_id = $1 AND c.place_id = $2`,
    [workspaceId, placeId],
  );
  const off = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM app.switched_off_place_chat($1)",
    [placeId],
  );
  return {
    channel: found.rows[0] ?? null,
    switchedOff: off.rows[0] ?? null,
    canSwitch: manages && !isPrivate,
  };
}

/**
 * The channel of a place. Null when the place does not exist for the actor, or the chat for a token. One tells a token
 * nothing of switching it, which is for a person alone.
 */
export function getPlaceChat(
  actor: Actor,
  place: ChatPlace,
): Promise<PlaceChat | null> {
  return withActingAccount(actor, async (client) => {
    const found = await selectPlace(client, place);
    if (!found || !(await seesChat(client, found.workspaceId))) return null;
    const manages = found.manages && actor.tokenId === undefined;
    return selectPlaceChat(client, place.id, { ...found, manages });
  });
}

export type SwitchPlaceChatResult =
  | { status: "switched"; chat: PlaceChat }
  | {
      status:
        | "not_found"
        | "forbidden"
        /** In a personal area there is nobody to talk to. */
        | "personal_place"
        | "archived_place";
    };

/**
 * Switches the channel of a place on or off. For whoever manages the place. The first time it gets the
 * name of the place. Off, it exists for nobody, and switching it on brings back the same with
 * everything in it. As it was already: nothing happens.
 */
export function switchPlaceChat(
  actor: Actor,
  place: ChatPlace,
  enabled: boolean,
): Promise<SwitchPlaceChatResult> {
  if (actor.tokenId !== undefined || !UUID.test(place.id)) {
    return Promise.resolve({ status: "not_found" });
  }
  return withActingAccount<SwitchPlaceChatResult>(actor, async (client) => {
    // Before the checks: whoever deletes the place or takes a role away holds it too.
    await lockPlace(client, place.id);
    const found = await selectPlace(client, place);
    if (!found) return { status: "not_found" };
    if (!found.manages) return { status: "forbidden" };
    if (enabled && found.isPrivate) return { status: "personal_place" };
    if (enabled && found.archived) return { status: "archived_place" };
    const { rows } = await client.query<{ id: string | null }>(
      "SELECT app.switch_place_chat($1, $2) AS id",
      [place.id, enabled],
    );
    const chat = await selectPlaceChat(client, place.id, found);
    // Switching off is told by the database, to each who loses it.
    if (rows[0]!.id && chat.channel) await recordChannel(client, chat.channel);
    return { status: "switched", chat };
  });
}

export type HideChatChannelResult =
  | { status: "hidden" }
  | {
      status:
        | "not_found"
        /** A channel with members is left instead. */
        | "not_of_place";
    };

/**
 * Takes the channel of a place or a direct conversation out of the list of the actor, or back into it.
 * That of a place stays hidden whatever is written in it, until the access to the place ends, a direct
 * conversation only until the next message. Nobody else learns of it.
 */
export function hideChatChannel(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  hidden: boolean,
): Promise<HideChatChannelResult> {
  if (
    actor.tokenId !== undefined ||
    !UUID.test(workspaceId) ||
    !UUID.test(channelId)
  ) {
    return Promise.resolve({ status: "not_found" });
  }
  return withActingAccount<HideChatChannelResult>(actor, async (client) => {
    const channel = await selectChannel(client, workspaceId, channelId);
    if (!channel) return { status: "not_found" };
    if (!fixedMembers(channel)) return { status: "not_of_place" };
    await client.query(
      `SELECT app.${channel.place ? "hide_place_chat" : "hide_direct_chat"}($1, $2)`,
      [channelId, hidden],
    );
    return { status: "hidden" };
  });
}
