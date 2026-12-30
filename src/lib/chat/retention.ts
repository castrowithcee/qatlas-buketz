import { setTimeout as pause } from "node:timers/promises";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import {
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import { instant } from "@/lib/tasks/sql";
import { CHAT_RETENTION_MAX_DAYS, CHAT_RETENTION_MIN_DAYS } from "./rules";
import { mayExist } from "./shared";

/**
 * How long the messages of a workspace stay, in channels and direct conversations alike. Without an end unless an owner
 * chose otherwise. A shorter time counts seven days after it was chosen, until then everybody who reads the chat is told
 * of it. The database keeps these rules by itself, see app.change_chat_days and app.purge_expired_chat.
 */

const daysSchema = z
  .int()
  .min(CHAT_RETENTION_MIN_DAYS)
  .max(CHAT_RETENTION_MAX_DAYS)
  .nullable();

export type ChatRetention = {
  /** What counts now. Null: without an end. */
  days: number | null;
  /** A shorter time that was chosen, and from when on it counts. */
  next: { days: number; from: string } | null;
  /** Of all settings of the workspace. */
  version: number;
};

async function selectRetention(
  client: PoolClient,
  workspaceId: string,
): Promise<ChatRetention | null> {
  const { rows } = await client.query<ChatRetention>(
    `SELECT chat_days AS days, version,
            CASE WHEN chat_next_days IS NOT NULL
                 THEN json_build_object('days', chat_next_days, 'from', ${instant("chat_next_from")}) END AS next
       FROM workspace_setting WHERE workspace_id = $1`,
    [workspaceId],
  );
  return rows[0] ?? null;
}

/** For everybody in the workspace, guests included. Null without it, and for a token, for which there is no chat. */
export function getChatRetention(
  actor: Actor,
  workspaceId: string,
): Promise<ChatRetention | null> {
  if (!mayExist(actor, workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    selectRetention(client, workspaceId),
  );
}

export type ChangeChatRetentionResult =
  | { status: "changed"; retention: ChatRetention }
  | { status: "invalid" }
  /**
   * Nothing changed. messages is how many would be deleted for good once the shorter time counts, to be passed on as
   * confirmed. One number for the whole workspace, which tells nothing about a single channel or conversation.
   */
  | { status: "confirmation_required"; messages: number }
  | { status: "version_conflict"; currentVersion: number }
  | { status: AdministrationDenied };

/**
 * For an owner in person with a confirmed TOTP, never for a token. Every shorter time needs confirmed: the number of
 * messages the person was told they lose. When another number would go by now, it asks again. A longer time counts at
 * once and takes a shorter one back that does not count yet.
 */
export async function changeChatRetention(
  actor: Actor,
  workspaceId: string,
  input: { days: unknown; version: number; confirmed: number | null },
): Promise<ChangeChatRetentionResult> {
  const days = daysSchema.safeParse(input.days);
  if (!days.success) return { status: "invalid" };
  const whole = (value: unknown) => z.int32().safeParse(value).data ?? null;
  return withActingAccount<ChangeChatRetentionResult>(actor, async (client) => {
    const denied =
      (await clientWorkspaceAdministrationDenied(
        client,
        actor,
        workspaceId,
        "places.manage",
      )) ?? (actor.tokenId === undefined ? null : "forbidden");
    if (denied) return { status: denied };
    const { rows } = await client.query<{
      result:
        | { status: "changed"; changed: boolean }
        | { status: "confirmation_required"; messages: number }
        | { status: "version_conflict"; currentVersion: number };
    }>("SELECT app.change_chat_days($1, $2, $3, $4) AS result", [
      workspaceId,
      days.data,
      whole(input.version),
      whole(input.confirmed),
    ]);
    const { result } = rows[0]!;
    if (result.status !== "changed") return result;
    const retention = (await selectRetention(client, workspaceId))!;
    // Whoever has the chat open is told of it there, or no longer.
    if (result.changed) {
      await recordChange(client, {
        workspaceId,
        projectId: null,
        objectType: "chat_retention",
        objectId: workspaceId,
        kind: "upsert",
        version: retention.version,
      });
    }
    return { status: "changed", retention };
  });
}

/** Its own type, because a first time over a large chat takes minutes and must not hold up other jobs. */
export const CHAT_RETENTION_JOB = "chat_messages.expire";
/** About so many messages per transaction, for which whoever writes in the channel waits. */
const MESSAGES = 200;
/** Whoever waited goes first. */
const PAUSE_MS = 10;

/**
 * Lets shorter times count whose seven days are over, and deletes the messages that are over. For the worker: it acts for
 * no account. It can stop after every step, the next run goes on where it was and asks again how long the workspace
 * keeps them.
 */
export async function purgeExpiredChatMessages(
  stopping: () => boolean,
): Promise<void> {
  const step = async (sql: string, values: unknown[] = []) =>
    (await query<{ more: boolean }>(sql, values)).rows[0]!.more;
  while (!stopping() && (await step("SELECT app.begin_chat_days() AS more")));
  const { rows } = await query<{ id: string }>(
    "SELECT id FROM app.expired_chats() AS id",
  );
  let failure: unknown;
  for (const { id } of rows) {
    try {
      while (
        !stopping() &&
        (await step("SELECT app.purge_expired_chat($1, $2) AS more", [
          id,
          MESSAGES,
        ]))
      ) {
        await pause(PAUSE_MS);
      }
    } catch (error) {
      // One channel that fails must not hold up the others.
      failure ??= error;
    }
  }
  if (failure) throw failure;
}
