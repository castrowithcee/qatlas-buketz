import { z } from "zod";
import { allowedNetworksSchema } from "@/lib/webhooks/address";

/**
 * Every setting of the instance: what a value has to look like, and what counts while there is none.
 * A new one is an entry here and a section on the page of the settings.
 */
export const INSTANCE_SETTINGS = {
  "webhooks.allowed_networks": {
    schema: allowedNetworksSchema,
    fallback: [] as string[],
  },
  "link_previews.enabled": {
    schema: z.boolean(),
    fallback: true as boolean,
  },
} satisfies Record<string, { schema: z.ZodType; fallback: unknown }>;

export type InstanceSettingKey = keyof typeof INSTANCE_SETTINGS;
export type InstanceSettingValue<K extends InstanceSettingKey> = z.output<
  (typeof INSTANCE_SETTINGS)[K]["schema"]
>;
