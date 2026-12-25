"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import { protectPage } from "@/lib/pages";
import { PAGE_RESTRICTED } from "./page-locked";

const INPUT = z.tuple([z.guid(), z.boolean()]);

const MESSAGES = {
  not_found: "Diese Seite gibt es nicht mehr, oder du siehst sie nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  restricted: PAGE_RESTRICTED,
};
const refused = (message: string) => ({ ok: false, message });

/** Locks a page against changes by mistake, or unlocks it. */
export async function setPageLockAction(
  pageId: string,
  isLocked: boolean,
): Promise<{ ok: boolean; message: string }> {
  const actor = await getSessionActor(await headers());
  if (!actor) return refused(SIGNED_OUT);
  const input = INPUT.safeParse([pageId, isLocked]);
  if (!input.success) {
    return refused("Die Anfrage ist unvollständig. Lade die Seite neu.");
  }
  const [id, isWanted] = input.data;
  const { status } = await protectPage(actor, id, isWanted ? "locked" : "none");
  refresh();
  return status === "changed"
    ? {
        ok: true,
        message: isWanted
          ? "Gesperrt. Unterseiten bleiben offen."
          : "Entsperrt",
      }
    : refused(MESSAGES[status]);
}
