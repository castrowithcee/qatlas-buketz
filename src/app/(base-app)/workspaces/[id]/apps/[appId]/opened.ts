import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import {
  findApp,
  getAppOrigin,
  listAppPeople,
  listOnlyApps,
  openApp,
  openAppAs,
} from "@/lib/apps";
import { readAppAddress } from "@/lib/apps/address-rules";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import {
  appAddressPath,
  baseAppSeenAsPath,
  ENTRY_PARAM,
} from "@/lib/auth/routes";
import { getBase } from "@/lib/bases";

/** Shared by the layout and the page of one request, so that nothing is read twice. */
const sessionActor = cache(async () => getSessionActor(await headers()));
const readAddress = cache(findApp);
const readApp = cache(openApp);
const readAppAs = cache(openAppAs);
const readOrigin = cache(getAppOrigin);
const readPeople = cache(listAppPeople);

/**
 * The app at the address as the account may use it, with the address that counts now. 404 for everything else, just the
 * same for one that is unknown, deleted, not published or without access.
 */
export async function requireApp(asked: string) {
  const { user } = await requireSession();
  const actor = await sessionActor();
  const known = readAppAddress(asked);
  const found = actor && known && (await readAddress(actor, known));
  const app = found && (await readApp(actor, found.id));
  if (!actor || !found || !app) notFound();
  return {
    app,
    address: found.address,
    account: { id: user.id, name: user.name || user.email },
    readOrigin: () => readOrigin(actor, app.id),
    readPeople: () => readPeople(actor, app.id),
    /** Null for whoever has more on the instance than apps. */
    readOnlyApps: () => listOnlyApps(actor),
    /** Of an archived base nothing of its apps can be changed. */
    isArchived: async (baseId: string) =>
      (await getBase(actor, baseId))?.archived !== false,
  };
}

type Search = Promise<{ [ENTRY_PARAM]?: string | string[] }>;

/** To the same page of the app with the entry that is open there. */
async function leadTo(
  address: string,
  pageId: string | undefined,
  search: Search,
): Promise<never> {
  const entry = (await search)[ENTRY_PARAM];
  const path = appAddressPath(address, pageId);
  redirect(
    typeof entry === "string"
      ? `${path}?${new URLSearchParams({ [ENTRY_PARAM]: entry })}`
      : path,
  );
}

/** From an address that the app had before, its id among them, to the one it has now. */
export async function leadToAddress(
  asked: string,
  pageId: string | undefined,
  search: Search,
) {
  const { address } = await requireApp(asked);
  if (address !== asked) await leadTo(address, pageId, search);
}

/** The same from below the workspace, where only the right one has the app. */
async function requireAppIn(workspaceId: string, appId: string) {
  const found = await requireApp(appId);
  if (found.app.workspaceId !== workspaceId) notFound();
  return found;
}

export async function leadFromWorkspace(
  workspaceId: string,
  appId: string,
  pageId: string | undefined,
  search: Search,
): Promise<never> {
  const { address } = await requireAppIn(workspaceId, appId);
  return leadTo(address, pageId, search);
}

/** Without it an address that leads nowhere would not say so in its title. */
export async function formerAppMetadata({
  params,
}: {
  params: Promise<{ id: string; appId: string }>;
}) {
  const { id, appId } = await params;
  await requireAppIn(id, appId);
  return {};
}

/** With the page, the first one without an id. Null when the app shows the account none at all. */
export async function requireAppPage(asked: string, pageId?: string) {
  const found = await requireApp(asked);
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
