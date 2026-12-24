"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";
import type { SavedViewAnswer, SavedViewRequest } from "@/app/_ui/saved-view";
import { answerViewRequest } from "@/app/_ui/saved-view-answer";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  BASE_VIEW_PRESENTATIONS,
  changeBaseView,
  createBaseView,
  getBase,
  removeBaseView,
  resolveBaseOptions,
  type BaseViewPresentation,
} from "@/lib/bases";
import { readAddress } from "./view-options";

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
  // Only one of the presentations below reaches the operations.
  type Shown = { presentation: BaseViewPresentation };
  return answerViewRequest(
    {
      place: "die Base",
      presentations: BASE_VIEW_PRESENTATIONS,
      canBeShared: true,
      async readOptions(query) {
        const { options } = readAddress(query);
        const resolved =
          isHere && (await resolveBaseOptions(actor, baseId, tableId, options));
        return resolved ? resolved.options : null;
      },
      create: (input) =>
        createBaseView(actor, baseId, tableId, input as typeof input & Shown),
      change: async (viewId, change) =>
        isHere
          ? changeBaseView(
              actor,
              baseId,
              tableId,
              viewId,
              change as typeof change & Partial<Shown>,
            )
          : missing,
      remove: async (viewId, version) =>
        isHere
          ? removeBaseView(actor, baseId, tableId, viewId, version)
          : missing,
    },
    request,
  );
}
