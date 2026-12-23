import { getAuth } from "@/lib/auth/server";
import { countSessionCheck } from "@/lib/rate-limit/clients";
import { tooManyRequests } from "@/lib/rate-limit/refusal";

export const dynamic = "force-dynamic";

async function handle(request: Request): Promise<Response> {
  // Better Auth ignores slashes at the end.
  const pathname = new URL(request.url).pathname.replace(/\/+$/, "");
  if (pathname === "/api/auth/get-session") {
    const refusal = await countSessionCheck(request.headers);
    if (refusal) return tooManyRequests(request.headers, refusal);
  }
  const response = await getAuth().handler(request);
  // Copied because redirect responses carry immutable headers.
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export { handle as GET, handle as POST };
