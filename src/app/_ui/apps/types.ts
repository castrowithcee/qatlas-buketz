import type { OpenAppBlock } from "@/lib/apps";

/** One block of an app as it is opened, by its type. */
export type BlockOf<T extends OpenAppBlock["type"]> = Extract<
  OpenAppBlock,
  { type: T }
>;
