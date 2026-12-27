"use server";

import { headers } from "next/headers";
import {
  getPersonAccess,
  getPlaceAccess,
  listAccessExternals,
  listAccessLinks,
  listAccessPeople,
  listAccessPlaces,
} from "@/lib/access";
import { accessCursorSchema } from "@/lib/api/endpoints/zugriffsuebersicht";
import { decodeCursor, encodeCursor } from "@/lib/api/query";
import { getSessionActor } from "@/lib/auth/access";
import type { AccessView } from "@/lib/auth/routes";
import { PAGE_SIZE } from "./page-size";

/*
 * Further pages of the lists. The operations check the caller; null stands for every refusal. The
 * cursor is what a page before answered, opaque to the browser.
 */

const paged = (cursor: string | null) => ({
  limit: PAGE_SIZE,
  after: cursor ? decodeCursor(cursor, accessCursorSchema) : null,
});

const answer = <T extends { next: object | null }>(result: T) => ({
  ...result,
  next: result.next && encodeCursor(result.next),
});

export async function loadAccessAction(
  workspaceId: string,
  view: AccessView,
  search: string,
  cursor: string,
) {
  const actor = await getSessionActor(await headers());
  if (!actor) return null;
  const query = { ...paged(cursor), search: String(search) };
  const list = {
    personen: listAccessPeople,
    orte: listAccessPlaces,
    externe: listAccessExternals,
    links: listAccessLinks,
  }[view];
  const result = await list(actor, workspaceId, query);
  return result.status === "ok" ? answer(result) : null;
}

export async function personAccessAction(
  workspaceId: string,
  accountId: string,
  cursor: string | null,
) {
  const actor = await getSessionActor(await headers());
  if (!actor) return null;
  const result = await getPersonAccess(
    actor,
    workspaceId,
    accountId,
    paged(cursor),
  );
  return result.status === "ok" ? answer(result) : null;
}

export async function placeAccessAction(
  workspaceId: string,
  placeId: string,
  cursor: string | null,
) {
  const actor = await getSessionActor(await headers());
  if (!actor) return null;
  const result = await getPlaceAccess(
    actor,
    workspaceId,
    placeId,
    paged(cursor),
  );
  return result.status === "ok" ? answer(result) : null;
}
