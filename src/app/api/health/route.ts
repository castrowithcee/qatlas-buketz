import { checkHealth } from "@/lib/health";
import { clientIp } from "@/lib/rate-limit";
import { memoryLimit } from "@/lib/rate-limit/memory";

export const dynamic = "force-dynamic";

/**
 * Per minute and address, in memory because it has to answer without the database. A check inside of
 * the container has the address of the container, so it counts apart from everybody else.
 */
const CHECKS = 300;
const refusedFor = memoryLimit();

export async function GET(request: Request): Promise<Response> {
  const seconds = refusedFor(clientIp(request.headers), CHECKS);
  if (seconds > 0) {
    return Response.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(Math.ceil(seconds)),
        },
      },
    );
  }
  const report = await checkHealth();
  return Response.json(report, {
    status: report.status === "ok" ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
