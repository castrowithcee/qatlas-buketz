import { query } from "@/lib/db";
import { deleteDoneJobs } from "@/lib/jobs";
import type { JobHandlers } from "../registry";

export const plattformHandlers: JobHandlers = {
  noop: async () => {},
  "jobs.cleanup": (_payload, _last, stopping) => deleteDoneJobs(stopping),
  "idempotency.cleanup": async () => {
    await query("SELECT app.delete_expired_idempotency_keys()");
  },
  "public_forms.cleanup": async () => {
    await query("SELECT app.delete_old_public_form_counts()");
  },
  "assistants.cleanup": async () => {
    await query("SELECT app.tidy_assistant_connections()");
  },
  "rate_limits.cleanup": async () => {
    await query("SELECT app.delete_unused_rate_limits()");
  },
};
