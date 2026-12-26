import type { NextRequest } from "next/server";
import { findApp, openApp } from "@/lib/apps";
import { getSessionFor } from "@/lib/auth/access";
import { accountActor } from "@/lib/auth/actor";
import type { EmbeddedApp } from "./request";

const answer = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * What the block of an app on a page shows, the same that its own address does. Not a Server Action, because those run
 * one after the other and cannot be aborted.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; appId: string }> },
): Promise<Response> {
  const { id, appId } = await params;
  const session = await getSessionFor(request.headers);
  if (!session) return answer({ error: "unauthorized" }, 401);
  const { user } = session;
  const actor = accountActor(user.id);
  const asked = appId.toLowerCase();
  const [found, app] = await Promise.all([
    findApp(actor, asked),
    openApp(actor, asked),
  ]);
  // The same without access and when the app belongs to another workspace than the address says.
  if (!found || app?.workspaceId !== id) {
    return answer({ error: "not_found" }, 404);
  }
  return answer({
    app,
    address: found.address,
    account: { id: user.id, name: user.name || user.email },
  } satisfies EmbeddedApp);
}
