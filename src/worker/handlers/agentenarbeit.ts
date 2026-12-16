import { endLapsedClaims } from "@/lib/agent-work";
import type { JobHandlers } from "../registry";

export const agentenarbeitHandlers: JobHandlers = {
  "claims.end": endLapsedClaims,
};
