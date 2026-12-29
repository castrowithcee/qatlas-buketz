import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import {
  findApp,
  getAppOrigin,
  getPublicAppState,
  listOnlyApps,
  managesAppIn,
  openApp,
  openAppAs,
  openPublicApp,
  type AppPerson,
} from "@/lib/apps";
import { readAppAddress } from "@/lib/apps/address-rules";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/page";
import {
  appAddressPath,
  baseAppSeenAsPath,
  ENTRY_PARAM,
  WITHOUT_ACCOUNT_ID,
} from "@/lib/auth/routes";
import { getBase } from "@/lib/bases";
import { checkPeople, findPeople } from "@/lib/people";

/** Shared by the layout and the page of one request, so that nothing is read twice. */
const sessionActor = cache(async () => getSessionActor(await headers()));
const readAddress = cache(findApp);
const readApp = cache(openApp);
const readAppAs = cache(openAppAs);
const readOrigin = cache(getAppOrigin);
const readPublic = cache(openPublicApp);
const readPerson = cache((actor: Actor, appId: string, personId: string) =>
  checkPeople(actor, { kind: "app_eyes", appId }, [personId]),
);

const EVERYBODY: AppPerson = { id: WITHOUT_ACCOUNT_ID, name: "Ohne Konto" };

/** Asked for with the account, so that many readers without one do not hold up the page. */
async function isOpenToAll(actor: Actor, baseId: string, appId: string) {
  const state = await getPublicAppState(actor, baseId, appId);
  return (
    state.status === "ok" && state.isPublic && state.refused !== "switched_off"
  );
}

/**
 * With whose eyes whoever manages the base can see the app, beside those with access, who are searched: without an
 * account as long as everybody opens it. Null when there is nobody at all.
 */
async function readEyes(
  actor: Actor,
  baseId: string,
  appId: string,
): Promise<AppPerson[] | null> {
  const [people, isOpen] = await Promise.all([
    findPeople(actor, { kind: "app_eyes", appId }, { limit: 1 }),
    isOpenToAll(actor, baseId, appId),
  ]);
  if (isOpen) return [EVERYBODY];
  return people && people.items.length > 0 ? [] : null;
}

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
    readEyes: (baseId: string) => readEyes(actor, baseId, app.id),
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
 * The app with the eyes of a person who has access to it, or as everybody gets it. 404 as above, also when the person
 * has none any more, the app is not public any more or the account does not manage the base any more.
 */
export async function requireAppAs(
  workspaceId: string,
  appId: string,
  personId: string,
) {
  const { user } = await requireSession();
  const actor = await sessionActor();
  if (!actor) notFound();
  const asEverybody = personId === WITHOUT_ACCOUNT_ID;
  const seen = asEverybody ? null : await readAppAs(actor, appId, personId);
  if (
    asEverybody
      ? !(await managesAppIn(actor, workspaceId, appId))
      : seen?.workspaceId !== workspaceId
  ) {
    notFound();
  }
  const app = seen ?? (await readPublic(appId));
  const origin = app && (await readOrigin(actor, app.id));
  if (!origin) notFound();
  const [[found], isOpen] = await Promise.all([
    asEverybody ? [] : readPerson(actor, app.id, personId),
    isOpenToAll(actor, origin.baseId, app.id),
  ]);
  const person: AppPerson | undefined = asEverybody
    ? isOpen
      ? EVERYBODY
      : undefined
    : found && { id: found.id, name: found.name };
  if (!person) notFound();
  return {
    app,
    isLimited: seen?.isLimited ?? false,
    others: isOpen ? [EVERYBODY] : [],
    person,
    asEverybody,
    accountId: user.id,
    baseId: origin.baseId,
  };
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
