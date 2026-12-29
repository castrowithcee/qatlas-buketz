"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { getSessionActor } from "@/lib/auth/access";
import { listFilePlaces } from "@/lib/files";

export type StorePlace = {
  id: string;
  kind: "project" | "teamspace";
  name: string;
};

/** The projects and teamspaces in which the account may edit, by name. Null when there is no answer for it. */
export async function storePlacesAction(
  workspaceId: string,
): Promise<StorePlace[] | null> {
  const actor = await getSessionActor(await headers());
  const id = z.uuid().safeParse(workspaceId);
  if (!actor || !id.success) return null;
  const places = await listFilePlaces(actor, id.data);
  return places.flatMap(({ id, kind, name, isOpen }) =>
    isOpen && (kind === "project" || kind === "teamspace")
      ? [{ id, kind, name }]
      : [],
  );
}
