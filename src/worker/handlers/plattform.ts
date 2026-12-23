import { query } from "@/lib/db";
import type { JobHandlers } from "../registry";

export const plattformHandlers: JobHandlers = {
  noop: async () => {},
  "idempotency.cleanup": async () => {
    await query("SELECT app.delete_expired_idempotency_keys()");
  },
  "rate_limits.cleanup": async () => {
    await query("SELECT app.delete_unused_rate_limits()");
  },
};
