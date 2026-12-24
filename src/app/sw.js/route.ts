import { SERVICE_WORKER } from "@/lib/notifications/push/service-worker";

export function GET() {
  return new Response(SERVICE_WORKER, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}
