import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { getAppOrigin, listAppPeople, openApp, openAppAs } from "@/lib/apps";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { getBase } from "@/lib/bases";
import { baseAppSeenAsPath } from "@/lib/auth/routes";

/** Shared by the layout and the page of one request, so that nothing is read twice. */
const sessionActor = cache(async () => getSessionActor(await headers()));
const readApp = cache(openApp);
const readAppAs = cache(openAppAs);
const readOrigin = cache(getAppOrigin);
const readPeople = cache(listAppPeople);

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
    readPeople: () => readPeople(actor, app.id),
    /** Of an archived base nothing of its apps can be changed. */
    isArchived: async (baseId: string) =>
      (await getBase(actor, baseId))?.archived !== false,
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

/**
 * The app with the eyes of a person who has access to it. 404 as above, also when the person has none any more or the
 * account does not manage the base any more.
 */
export async function requireAppAs(
  workspaceId: string,
  appId: string,
  personId: string,
) {
  await requireSession();
  const actor = await sessionActor();
  const app = actor && (await readAppAs(actor, appId, personId));
  if (!actor || !app || app.workspaceId !== workspaceId) notFound();
  const people = await readPeople(actor, app.id);
  const origin = await readOrigin(actor, app.id);
  const person = people.find(({ id }) => id === personId.toLowerCase());
  if (!person || !origin) notFound();
  return { app, people, person, baseId: origin.baseId };
}

/** With the page. One that the person does not get leads to the first one, it may be shown to the account alone. */
export async function requireAppPageAs(
  workspaceId: string,
  appId: string,
  personId: string,
  pageId?: string,
) {
  const found = await requireAppAs(workspaceId, appId, personId);
  const { app, person } = found;
  const page = pageId
    ? app.pages.find(({ id }) => id === pageId)
    : (app.pages[0] ?? null);
  if (page === undefined) {
    redirect(baseAppSeenAsPath(workspaceId, app.id, person.id));
  }
  return { ...found, page };
}
