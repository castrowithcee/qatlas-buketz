"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import {
  getBaseProtection,
  listBaseEditorGroups,
  protectBase,
  restrictBase,
  unrestrictBase,
} from "@/lib/bases";
import { BASE_EDITORS_MAX } from "@/lib/bases/rules";
import { BASE_PROTECTED } from "./base-locked";
import type { LockChange, LockPerson } from "./lock-people";

const INPUT = z.tuple([z.guid(), z.boolean()]);
const ids = z.array(z.guid());
const CHANGE = z.tuple([
  z.guid(),
  z.union([
    z.object({ lock: z.literal("locked").nullable() }),
    z.object({ lock: z.literal("restricted"), accounts: ids, groups: ids }),
  ]),
]);

const MESSAGES = {
  not_found: "Diese Base gibt es nicht mehr, oder du siehst sie nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  restricted: BASE_PROTECTED.restricted,
};
const MANAGED = {
  not_found: MESSAGES.not_found,
  forbidden:
    "Bestimmte Personen festlegen dürfen nur Verwalter dieser Base. Nichts wurde geändert.",
  unknown_editor:
    "Jemand davon darf diese Base nicht bearbeiten oder ist nicht mehr da. Nichts wurde geändert. Gib zuerst an der Base das Recht dazu.",
  too_many: `Mehr als ${BASE_EDITORS_MAX} Personen und Gruppen passen nicht auf die Liste. Nichts wurde geändert.`,
};
const INVALID = "Die Anfrage ist unvollständig. Lade die Seite neu.";

type Answer = { ok: boolean; message: string };
const refused = (message: string): Answer => ({ ok: false, message });
const done = (message: string): Answer => ({ ok: true, message });

/** Locks a base against changes by mistake, or unlocks it. */
export async function setBaseLockAction(
  baseId: string,
  isLocked: boolean,
): Promise<Answer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return refused(SIGNED_OUT);
  const input = INPUT.safeParse([baseId, isLocked]);
  if (!input.success) return refused(INVALID);
  const [id, isWanted] = input.data;
  const { status } = await protectBase(actor, id, isWanted ? "locked" : "none");
  refresh();
  return status === "changed"
    ? done(isWanted ? "Gesperrt" : "Entsperrt")
    : refused(MESSAGES[status]);
}

/** Leaves the base to everybody with the right, to nobody for now or to those on a list. */
export async function changeBaseLockAction(
  baseId: string,
  change: LockChange,
): Promise<Answer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return refused(SIGNED_OUT);
  const input = CHANGE.safeParse([baseId, change]);
  if (!input.success) return refused(INVALID);
  const [id, to] = input.data;
  // Also after a refusal: whoever sees the window then sees what holds now.
  refresh();
  if (to.lock === "restricted") {
    const { status } = await restrictBase(actor, id, to);
    return status === "changed"
      ? done("Gespeichert")
      : refused(MANAGED[status]);
  }
  const hadList = !!(await getBaseProtection(actor, id))?.restriction;
  if (hadList) {
    const { status } = await unrestrictBase(actor, id);
    if (status !== "changed") return refused(MANAGED[status]);
    if (!to.lock) return done("Die Liste ist aufgehoben.");
  }
  const { status } = await protectBase(actor, id, to.lock ?? "none");
  if (status === "changed") return done(to.lock ? "Gesperrt" : "Entsperrt");
  return refused(
    hadList
      ? "Die Liste ist aufgehoben, aber sperren ließ sich die Base nicht."
      : MESSAGES[status],
  );
}

/** The groups that the account can put on the list of the base. The people are searched for. */
export async function loadBaseEditorGroupsAction(
  baseId: string,
): Promise<{ groups: LockPerson[] } | { message: string }> {
  const actor = await getSessionActor(await headers());
  if (!actor) return { message: SIGNED_OUT };
  const id = z.guid().safeParse(baseId);
  if (!id.success) return { message: INVALID };
  const found = await listBaseEditorGroups(actor, id.data);
  return found.status === "ok"
    ? { groups: found.groups }
    : { message: MANAGED[found.status] };
}
