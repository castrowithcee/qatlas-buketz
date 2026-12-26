import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { getBase, listBaseTables } from "@/lib/bases";
import { hasPlacePermission } from "@/lib/permissions";

/** Shared by the layout and the page of one request, so that nothing is read twice. */
const sessionActor = cache(async () => getSessionActor(await headers()));
const readBase = cache(getBase);

/** 404 without access, and when the base belongs to another workspace than the address says. */
export async function requireBase(workspaceId: string, baseId: string) {
  const session = await requireSession();
  const actor = await sessionActor();
  const base = actor && (await readBase(actor, baseId));
  if (!actor || !base || base.workspaceId !== workspaceId) notFound();
  const canManage = await hasPlacePermission(
    "base",
    actor,
    baseId,
    "project.manage",
  );
  return {
    session,
    actor,
    base,
    canManage,
    /** Whether it takes changes from whoever may make them. */
    takesChanges: !base.archived && base.isOpen,
  };
}

/** The base with its tables in their order, with what a change of one is based on. */
export async function requireBaseTables(workspaceId: string, baseId: string) {
  const found = await requireBase(workspaceId, baseId);
  const page = await listBaseTables(found.actor, baseId, {
    limit: 500,
    after: null,
  });
  if (!page) notFound();
  return { ...found, tables: page.items };
}
