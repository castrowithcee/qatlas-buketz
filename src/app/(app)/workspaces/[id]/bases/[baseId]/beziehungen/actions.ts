"use server";

import { BASE_PROTECTED } from "@/app/_ui/base-locked";
import { refresh } from "next/cache";
import { actor } from "@/app/_ui/field-actions";
import { arrangeBaseDiagram, getBase, type DiagramPosition } from "@/lib/bases";

const REFUSALS = {
  not_found: "Diese Base gibt es hier nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  archived: "Die Base ist archiviert.",
  ...BASE_PROTECTED,
  invalid_position: "Die Anordnung hat sich inzwischen geändert.",
} as const;

/** Null when the positions are stored, else what to say. */
export async function arrangeAction(
  workspaceId: string,
  baseId: string,
  moved: DiagramPosition[],
  placed: DiagramPosition[],
): Promise<string | null> {
  const who = await actor();
  const base = await getBase(who, baseId);
  if (base?.workspaceId !== workspaceId) return REFUSALS.not_found;
  const { status } = await arrangeBaseDiagram(who, baseId, { moved, placed });
  refresh();
  return status === "arranged" ? null : REFUSALS[status];
}
