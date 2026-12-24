import type { PoolClient } from "pg";

/** Transaction setting that the policies for shared pages read. */
export const SHARED_PAGES_SETTING = "buketz.shared_pages";

/**
 * Shows the queries in fn what is shared with the actor (app.shared_pages), next to what it sees in
 * places. Others may follow in the same transaction. Only for operations made for shared pages: they
 * tell neither the place nor the page above, the position, who worked or a time of day. To
 * everything else a shared page does not exist.
 */
export async function withSharedPages<T>(
  client: Pick<PoolClient, "query">,
  fn: () => Promise<T>,
): Promise<T> {
  const open = (value: "on" | "off") =>
    client.query("SELECT set_config($1, $2, true)", [
      SHARED_PAGES_SETTING,
      value,
    ]);
  await open("on");
  try {
    return await fn();
  } finally {
    // Also after a refusal, which may be caught. A failed transaction takes it back by itself, and
    // its error must not be hidden.
    await open("off").catch(() => undefined);
  }
}
