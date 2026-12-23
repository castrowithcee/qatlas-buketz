import { z } from "zod";

/** How many change streams stay open at once in one app process. Safe for the browser. */
export type StreamLimits = {
  /** Of an account over its sessions, so one for every visible window. */
  account: number;
  /** Of each API token. They never count against the windows of the account. */
  token: number;
};

export const DEFAULT_STREAM_LIMITS: StreamLimits = { account: 30, token: 10 };
export const MAX_STREAM_LIMIT = 1000;

const limit = z.int().min(1).max(MAX_STREAM_LIMIT);
export const streamLimitsSchema = z.strictObject({
  account: limit,
  token: limit,
});
