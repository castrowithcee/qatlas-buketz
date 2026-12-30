import type { PoolClient } from "pg";

/** Opens the files of templates for the queries in fn, like withChatFiles. Whoever sees the template reads them. */
export async function withTemplateFiles<T>(
  client: PoolClient,
  fn: () => Promise<T>,
): Promise<T> {
  const open = (value: "on" | "off") =>
    client.query("SELECT set_config('buketz.template_files', $1, true)", [
      value,
    ]);
  await open("on");
  const result = await fn();
  await open("off");
  return result;
}
