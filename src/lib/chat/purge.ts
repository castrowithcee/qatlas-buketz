import { query } from "@/lib/db";

/**
 * Deletes for good the channels that have been in the trash for as long as their workspace keeps it.
 * For the worker: it acts for no account. It can stop after every step, app.purge_chat_channel goes
 * on where it was and checks again whether the time is over.
 */
export async function purgeChatChannels(
  stopping: () => boolean,
): Promise<void> {
  const { rows } = await query<{ id: string }>(
    "SELECT id FROM app.expired_chat_channels() AS id",
  );
  let failure: unknown;
  for (const { id } of rows) {
    try {
      let more = true;
      while (more && !stopping()) {
        const step = await query<{ more: boolean }>(
          "SELECT app.purge_chat_channel($1) AS more",
          [id],
        );
        more = step.rows[0]!.more;
      }
    } catch (error) {
      // One channel that cannot be deleted must not hold up the others.
      failure ??= error;
    }
  }
  if (failure) throw failure;
}
