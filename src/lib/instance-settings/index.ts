import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import {
  INSTANCE_SETTINGS,
  type InstanceSettingKey,
  type InstanceSettingValue,
} from "./catalog";

export type { InstanceSettingKey, InstanceSettingValue } from "./catalog";

/**
 * Settings of the whole instance, stored in the database. Anyone on the server side may read them,
 * only an instance admin in person with a confirmed second factor changes them.
 */

export type StoredInstanceSetting<K extends InstanceSettingKey> = {
  value: InstanceSettingValue<K>;
  /** Goes along with a change. Null while nothing is stored. */
  version: string | null;
};

/** A stored value that does not fit any more counts as none. */
export async function readInstanceSetting<K extends InstanceSettingKey>(
  key: K,
  /** For who is in a transaction and must not wait for a second connection. */
  run: typeof query = query,
): Promise<StoredInstanceSetting<K>> {
  const { rows } = await run<{ value: unknown; version: string }>(
    "SELECT value, updated_at::text AS version FROM instance_setting WHERE key = $1",
    [key],
  );
  const { schema, fallback } = INSTANCE_SETTINGS[key];
  const parsed = rows[0] && schema.safeParse(rows[0].value);
  return {
    value: (parsed?.success
      ? parsed.data
      : fallback) as InstanceSettingValue<K>,
    version: rows[0]?.version ?? null,
  };
}

/** Read anew on every call, so that a change counts at once in app and worker. */
export async function getInstanceSetting<K extends InstanceSettingKey>(
  key: K,
): Promise<InstanceSettingValue<K>> {
  return (await readInstanceSetting(key)).value;
}

export type ChangeInstanceSettingResult<
  K extends InstanceSettingKey = InstanceSettingKey,
> =
  | { status: "changed" }
  /** Changed by somebody else since version was read. */
  | { status: "conflict" }
  /**
   * For every lower limit of the trash. Nothing changed. entries is how many deleted tasks, pages
   * and files of all workspaces would be deleted for good, to be passed on as confirmed.
   */
  | (K extends "trash.max_days"
      ? { status: "confirmation_required"; entries: number }
      : never)
  | { status: "forbidden" }
  /** issues[].message is the code of the schema of the key. */
  | { status: "invalid"; issues: { path: PropertyKey[]; message: string }[] };

/** When another number of entries would go by now than was confirmed, it asks again. */
export async function changeInstanceSetting<K extends InstanceSettingKey>(
  actor: Actor,
  key: K,
  value: unknown,
  version: string | null,
  confirmed: number | null = null,
): Promise<ChangeInstanceSettingResult<K>> {
  const parsed = INSTANCE_SETTINGS[key].schema.safeParse(value);
  if (!parsed.success) {
    return { status: "invalid", issues: parsed.error.issues };
  }
  try {
    return await withActingAccount(actor, async (client) => {
      // For the log: what counted before the first change of a setting.
      await client.query(
        "SELECT set_config('buketz.setting_fallback', $1, true)",
        [JSON.stringify(INSTANCE_SETTINGS[key].fallback)],
      );
      const { rows } = await client.query<{
        result: ChangeInstanceSettingResult<K>;
      }>("SELECT app.change_instance_setting($1, $2, $3, $4) AS result", [
        key,
        JSON.stringify(parsed.data),
        version,
        z.int32().safeParse(confirmed).data ?? null,
      ]);
      return rows[0]!.result;
    });
  } catch (error) {
    // insufficient_privilege: the function checks who acts.
    if ((error as { code?: string }).code !== "42501") throw error;
    return { status: "forbidden" };
  }
}
