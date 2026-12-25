import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getAppOrigin, openApp } from "@/lib/apps";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";

/** Shared by the layout and the page of one request, so that nothing is read twice. */
const sessionActor = cache(async () => getSessionActor(await headers()));
const readApp = cache(openApp);
const readOrigin = cache(getAppOrigin);

/**
 * The app as the account may use it. 404 for everything else, just the same for one that is unknown, deleted, not
 * published, without access or in another workspace than the address says.
 */
export async function requireApp(workspaceId: string, appId: string) {
  const { user } = await requireSession();
  const actor = await sessionActor();
  const app = actor && (await readApp(actor, appId));
  if (!actor || !app || app.workspaceId !== workspaceId) notFound();
  return {
    app,
    account: { id: user.id, name: user.name },
    readOrigin: () => readOrigin(actor, app.id),
  };
}

/** With the page, the first one without an id. Null when the app shows the account none at all. */
export async function requireAppPage(
  workspaceId: string,
  appId: string,
  pageId?: string,
) {
  const found = await requireApp(workspaceId, appId);
  const { pages } = found.app;
  const page = pageId
    ? pages.find(({ id }) => id === pageId)
    : (pages[0] ?? null);
  if (page === undefined) notFound();
  return { ...found, page };
}
