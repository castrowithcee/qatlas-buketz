import { query } from "@/lib/db";

/** Tells of a message of the chat, 15 seconds after it. Its payload comes from app.queue_chat_notice. */
export const CHAT_NOTIFY_JOB = "notifications.chat";

/**
 * Tells everybody whom a message concerns, see app.tell_of_chat_message. For the worker. Each account has a transaction
 * of its own, so that none holds up another one who reads meanwhile. Doing it again changes nothing.
 */
export async function tellOfChatMessage(payload: unknown): Promise<void> {
  const { messageId } = payload as { messageId: string };
  const { rows } = await query<{ accountId: string; event: string }>(
    `SELECT account_id AS "accountId", event FROM app.chat_message_recipients($1)`,
    [messageId],
  );
  let failure: unknown;
  for (const { accountId, event } of rows) {
    try {
      await query("SELECT app.tell_of_chat_message($1, $2, $3)", [
        messageId,
        accountId,
        event,
      ]);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}
