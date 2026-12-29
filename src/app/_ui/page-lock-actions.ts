"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import {
  getPageProtection,
  listPageEditorGroups,
  protectPage,
  restrictPage,
  unrestrictPage,
} from "@/lib/pages";
import { PAGE_EDITORS_MAX } from "@/lib/pages/rules";
import type { LockChange, LockPerson } from "./lock-people";
import { PAGE_RESTRICTED } from "./page-locked";

const INPUT = z.tuple([z.guid(), z.boolean()]);
const ids = z.array(z.guid());
const CHANGE = z.tuple([
  z.guid(),
  z.union([
    z.object({ lock: z.literal("locked").nullable() }),
    z.object({
      lock: z.literal("restricted"),
      accounts: ids,
      groups: ids,
      covers: z.boolean(),
    }),
  ]),
]);

const MESSAGES = {
  not_found: "Diese Seite gibt es nicht mehr, oder du siehst sie nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  restricted: PAGE_RESTRICTED,
};
const MANAGED = {
  not_found: MESSAGES.not_found,
  forbidden:
    "Bestimmte Personen festlegen dürfen nur Verwalter dieses Ortes. Nichts wurde geändert.",
  unknown_editor:
    "Jemand davon darf diese Seite nicht bearbeiten oder ist nicht mehr da. Nichts wurde geändert. Gib zuerst am Ort das Recht dazu.",
  too_many: `Mehr als ${PAGE_EDITORS_MAX} Personen und Gruppen passen nicht auf die Liste. Nichts wurde geändert.`,
};
const LOCKED = "Gesperrt. Unterseiten bleiben offen.";
const INVALID = "Die Anfrage ist unvollständig. Lade die Seite neu.";

type Answer = { ok: boolean; message: string };
const refused = (message: string): Answer => ({ ok: false, message });
const done = (message: string): Answer => ({ ok: true, message });

/** Locks a page against changes by mistake, or unlocks it. */
export async function setPageLockAction(
  pageId: string,
  isLocked: boolean,
): Promise<Answer & { isFinal?: boolean }> {
  const actor = await getSessionActor(await headers());
  if (!actor) return refused(SIGNED_OUT);
  const input = INPUT.safeParse([pageId, isLocked]);
  if (!input.success) return refused(INVALID);
  const [id, isWanted] = input.data;
  const result = await protectPage(actor, id, isWanted ? "locked" : "none");
  refresh();
  if (result.status !== "changed") return refused(MESSAGES[result.status]);
  // Nobody locks a page that has a list of its own.
  const isFinal = result.page.protection === "restricted";
  return { ...done(isWanted ? LOCKED : "Entsperrt"), isFinal };
}

/** Leaves the page to everybody with the right, to nobody for now or to those on a list. */
export async function changePageLockAction(
  pageId: string,
  change: LockChange,
): Promise<Answer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return refused(SIGNED_OUT);
  const input = CHANGE.safeParse([pageId, change]);
  if (!input.success) return refused(INVALID);
  const [id, to] = input.data;
  // Also after a refusal: whoever sees the window then sees what holds now.
  refresh();
  if (to.lock === "restricted") {
    const { accounts, groups, covers } = to;
    const { status } = await restrictPage(actor, id, {
      accounts,
      groups,
      subpages: covers,
    });
    return status === "changed"
      ? done("Gespeichert")
      : refused(MANAGED[status]);
  }
  const restriction = (await getPageProtection(actor, id))?.restriction;
  const hadList = !!restriction && !restriction.inheritedFrom;
  if (hadList) {
    const { status } = await unrestrictPage(actor, id);
    if (status !== "changed") return refused(MANAGED[status]);
    if (!to.lock) return done("Die Liste ist aufgehoben.");
  }
  const { status } = await protectPage(actor, id, to.lock ?? "none");
  if (status === "changed") return done(to.lock ? LOCKED : "Entsperrt");
  return refused(
    hadList
      ? "Die Liste ist aufgehoben, aber sperren ließ sich die Seite nicht."
      : MESSAGES[status],
  );
}

/** The groups that the account can put on the list of the page. The people are searched for. */
export async function loadPageEditorGroupsAction(
  pageId: string,
): Promise<{ groups: LockPerson[] } | { message: string }> {
  const actor = await getSessionActor(await headers());
  if (!actor) return { message: SIGNED_OUT };
  const id = z.guid().safeParse(pageId);
  if (!id.success) return { message: INVALID };
  const found = await listPageEditorGroups(actor, id.data);
  return found.status === "ok"
    ? { groups: found.groups }
    : { message: MANAGED[found.status] };
}
