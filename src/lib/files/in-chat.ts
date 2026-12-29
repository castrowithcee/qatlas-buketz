import type { PoolClient } from "pg";

/**
 * Opens the files of the chat for the queries in fn. They lie in no place, and the database hides them from every other
 * query, so lists, searches and moves never meet one. Who may read which decides app.sees_chat_file.
 */
export async function withChatFiles<T>(
  client: PoolClient,
  fn: () => Promise<T>,
): Promise<T> {
  const open = (value: "on" | "off") =>
    client.query("SELECT set_config('buketz.chat_files', $1, true)", [value]);
  await open("on");
  const result = await fn();
  await open("off");
  return result;
}
