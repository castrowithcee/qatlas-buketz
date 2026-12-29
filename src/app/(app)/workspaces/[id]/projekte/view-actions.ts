"use server";

import { redirect } from "next/navigation";
import type { SavedViewAnswer, SavedViewRequest } from "@/app/_ui/saved-view";
import { answerViewRequest } from "@/app/_ui/saved-view-answer";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  changeProjectView,
  createProjectView,
  removeProjectView,
} from "@/lib/views/projects";
import { PROJECT_VIEW_PRESENTATIONS } from "@/lib/views/rules";
import { currentActor } from "../../../own-workspaces";
import { loadProjectSource, withPeopleOf } from "./data";
import { readProjectView } from "./view-options";

/** Like savedViewAction for the views of the project overview. */
export async function projectViewAction(
  workspaceId: string,
  request: SavedViewRequest,
): Promise<SavedViewAnswer> {
  const actor = await currentActor();
  if (!actor) redirect(SIGN_IN_PATH);
  return answerViewRequest(
    {
      place: "den Workspace",
      presentations: PROJECT_VIEW_PRESENTATIONS,
      canBeShared: true,
      async readOptions(query) {
        const source = await loadProjectSource(actor, workspaceId);
        if (!source) return null;
        const options = readProjectView(
          query,
          await withPeopleOf(actor, source, [query]),
        );
        delete options.view;
        delete options.presentation;
        return options;
      },
      create: (input) => createProjectView(actor, workspaceId, input),
      change: (viewId, change) =>
        changeProjectView(actor, workspaceId, viewId, change),
      remove: (viewId, version) =>
        removeProjectView(actor, workspaceId, viewId, version),
    },
    request,
  );
}
