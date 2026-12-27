import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { log, type LogFields } from "@/lib/log";

/**
 * One line per error answer of the API, to be counted by route and code. It carries no part of
 * the request: the route is the pattern, never the path that was called.
 */
export function logApiError(entry: {
  method: string;
  route: string;
  status: number;
  code: string;
  startedAt: number;
  /** Name and code of an unexpected error, from errorFields. */
  fault?: LogFields;
}): void {
  const { startedAt, fault, status, ...fields } = entry;
  // 507 is a refusal, not a fault.
  log(
    status >= 500 && status !== 507 ? "error" : "info",
    "api error response",
    {
      ...fields,
      status,
      durationMs: Math.round(performance.now() - startedAt),
      // Nested, because the driver's "code" would overwrite the code of the answer.
      ...(fault ? { fault } : {}),
    },
  );
}

/**
 * The pattern of the running route, /api/v1/projects/{projectId}/tasks. Taken from what Next.js
 * knows about the route file, so no route has to name itself.
 * shortcut: internal Next.js API; the integration test fails if an upgrade changes it.
 */
export function routePattern(): string {
  const route = workAsyncStorage.getStore()?.route;
  return route?.replace(/\[+(?:\.\.\.)?([^\]]+)\]+/g, "{$1}") ?? "unknown";
}
