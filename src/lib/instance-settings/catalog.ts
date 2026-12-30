import { z } from "zod";
import {
  DEFAULT_LIMIT_VALUES,
  limitValuesSchema,
} from "@/lib/rate-limit/values";
import {
  DEFAULT_STREAM_LIMITS,
  streamLimitsSchema,
} from "@/lib/sync/stream-limits";
import { allowedNetworksSchema } from "@/lib/webhooks/address";
import { trashDaysSchema, type TrashDays } from "@/lib/workspaces/trash-days";

const signInKeysSchema = z
  .object({ siteKey: z.string(), encrypted: z.string(), isTest: z.boolean() })
  .nullable();

/**
 * Every setting of the instance: what a value has to look like, and what counts while there is none.
 * A new one is an entry here and a row on the page of the settings.
 */
export const INSTANCE_SETTINGS = {
  "webhooks.allowed_networks": {
    schema: allowedNetworksSchema,
    fallback: [] as string[],
  },
  // Private networks that notifications on phones may reach. Public addresses need no entry.
  "push.allowed_networks": {
    schema: allowedNetworksSchema,
    fallback: [] as string[],
  },
  // The most a workspace may choose for its trash. The migration stores 365. Without a row or with a
  // value that does not fit, app.effective_trash_days ends nothing.
  "trash.max_days": {
    schema: trashDaysSchema,
    fallback: "unlimited" as TrashDays,
  },
  "link_previews.enabled": {
    schema: z.boolean(),
    fallback: true as boolean,
  },
  // Asks GitHub once a day for the newest release of Qatlas One, see src/lib/releases.
  "release_check.enabled": {
    schema: z.boolean(),
    fallback: true as boolean,
  },
  // The operator backs up in another way than with the service "backup", so its age is no trouble.
  "backup.external": {
    schema: z.boolean(),
    fallback: false as boolean,
  },
  "sync.stream_limits": {
    schema: streamLimitsSchema,
    fallback: DEFAULT_STREAM_LIMITS,
  },
  "api.limits": {
    schema: limitValuesSchema,
    fallback: DEFAULT_LIMIT_VALUES,
  },
  // The keys of a widget of Cloudflare Turnstile for the sign-in of Qatlas One itself, see sign-in-keys.ts. The secret is
  // encrypted, and nothing but that file and src/lib/auth/sign-in-protection.ts reads the value.
  "sign_in.turnstile": {
    schema: signInKeysSchema,
    fallback: null as z.output<typeof signInKeysSchema>,
  },
} satisfies Record<string, { schema: z.ZodType; fallback: unknown }>;

export type InstanceSettingKey = keyof typeof INSTANCE_SETTINGS;
export type InstanceSettingValue<K extends InstanceSettingKey> = z.output<
  (typeof INSTANCE_SETTINGS)[K]["schema"]
>;
