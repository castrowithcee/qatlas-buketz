import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { getTimeZone } from "@/lib/accounts/time-zone";
import {
  getAccessTotals,
  getPersonAccess,
  listAccessExternals,
  listAccessLinks,
  listAccessPeople,
  listAccessPlaces,
} from "@/lib/access";
import { encodeCursor } from "@/lib/api/query";
import { getSessionActor } from "@/lib/auth/access";
import { readAuthEnv } from "@/lib/auth/config";
import { requireSession } from "@/lib/auth/page";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { getExternalAccess } from "@/lib/workspaces/external-access";
import { AccessOverview, type ListData } from "./access-view";
import { PAGE_SIZE } from "./page-size";
import { readAccessQuery } from "./view";

export const metadata: Metadata = { title: "Zugriffe – Qatlas One" };

export default async function AccessPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await getSessionActor(await headers());
  if (!actor) notFound();
  const totals = await getAccessTotals(actor, id);
  if (totals.status === "totp_required") redirect(TOTP_SETUP_PATH);
  // Without the permission the page does not exist for this account.
  if (totals.status !== "ok") notFound();

  const { view, search, person } = readAccessQuery(await searchParams);
  const query = { limit: PAGE_SIZE, after: null, search };
  let list: ListData;
  let hidesPlaces = false;
  let agents = 0;
  if (view === "orte") {
    const result = await listAccessPlaces(actor, id, query);
    if (result.status !== "ok") notFound();
    list = { view, items: result.items, next: cursorOf(result.next) };
  } else if (view === "links") {
    const result = await listAccessLinks(actor, id, query);
    if (result.status !== "ok") notFound();
    hidesPlaces = result.hidesPlaces;
    list = { view, items: result.items, next: cursorOf(result.next) };
  } else {
    const read = view === "externe" ? listAccessExternals : listAccessPeople;
    const result = await read(actor, id, query);
    if (result.status !== "ok") notFound();
    hidesPlaces = result.hidesPlaces;
    if ("agents" in result) agents = result.agents;
    const items = [...result.items];
    // The person of the address may be further down than the first page reaches.
    if (person && !search && !items.some((item) => item.id === person)) {
      const found = await getPersonAccess(actor, id, person, {
        limit: 1,
        after: null,
      });
      if (
        found.status === "ok" &&
        (view === "personen" || found.person.external)
      ) {
        items.unshift(found.person);
      }
    }
    list = { view, items, next: cursorOf(result.next) };
  }
  // Only owners have the page of the shares; without usage.view there is no answer about it.
  const external =
    view === "links" ? await getExternalAccess(actor, id) : undefined;

  return (
    <AppPage title="Zugriffe">
      <AccessOverview
        workspaceId={id}
        search={search}
        person={person}
        timeZone={await getTimeZone(actor)}
        publicUrl={readAuthEnv().publicUrl.href}
        totals={totals.totals}
        list={list}
        hidesPlaces={hidesPlaces}
        agents={agents}
        endsPublicLinks={
          external?.status === "ok" && external.access.endsPublicLinks
        }
      />
    </AppPage>
  );
}

const cursorOf = (next: object | null) => next && encodeCursor(next);
