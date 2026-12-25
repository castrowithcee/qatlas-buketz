"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";
import type { SavedViewAnswer, SavedViewRequest } from "@/app/_ui/saved-view";
import { answerViewRequest } from "@/app/_ui/saved-view-answer";
import { entryField } from "@/lib/bases/view-options";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  changeBaseView,
  createBaseView,
  getBase,
  listBaseFields,
  removeBaseView,
  resolveBaseOptions,
} from "@/lib/bases";
import { fitted, PAGE_PRESENTATIONS, readAddress } from "./view-options";

/** Like projectViewAction for the views of a table. */
export async function entryViewAction(
  {
    workspaceId,
    baseId,
    tableId,
  }: { workspaceId: string; baseId: string; tableId: string },
  request: SavedViewRequest,
): Promise<SavedViewAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) redirect(SIGN_IN_PATH);
  const isHere = (await getBase(actor, baseId))?.workspaceId === workspaceId;
  const missing = { status: "not_found" } as const;
  return answerViewRequest(
    {
      place: "die Base",
      presentations: PAGE_PRESENTATIONS,
      canBeShared: true,
      async readOptions(query, presentation) {
        if (!isHere) return null;
        const [resolved, fields] = await Promise.all([
          resolveBaseOptions(
            actor,
            baseId,
            tableId,
            readAddress(query).options,
            presentation,
          ),
          listBaseFields(actor, baseId, tableId, { limit: 500, after: null }),
        ]);
        return (
          resolved &&
          fields &&
          fitted(resolved.options, fields.items.map(entryField), presentation)
        );
      },
      create: (input) => createBaseView(actor, baseId, tableId, input),
      change: async (viewId, change) =>
        isHere
          ? changeBaseView(actor, baseId, tableId, viewId, change)
          : missing,
      remove: async (viewId, version) =>
        isHere
          ? removeBaseView(actor, baseId, tableId, viewId, version)
          : missing,
    },
    request,
  );
}
