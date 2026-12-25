import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getAppEditor } from "@/lib/apps";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";

/** Shared by the layout and the page of one request, so that nothing is read twice. */
const readEditor = cache(async (workspaceId: string, appId: string) => {
  const actor = await getSessionActor(await headers());
  return actor && (await getAppEditor(actor, workspaceId, appId));
});

/** The app for whoever manages its base. 404 for everybody else, just as for one that does not exist. */
export async function requireAppEditor(workspaceId: string, appId: string) {
  const { user } = await requireSession();
  const opened = await readEditor(workspaceId, appId);
  if (!opened) notFound();
  return { accountId: user.id, opened };
}
