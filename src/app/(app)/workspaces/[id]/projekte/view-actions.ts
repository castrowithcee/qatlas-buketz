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
import {
  PROJECT_VIEW_PRESENTATIONS,
  type ProjectViewPresentation,
} from "@/lib/views/rules";
import { currentActor } from "../../../own-workspaces";
import { loadProjectSource } from "./data";
import { readProjectView } from "./view-options";

/** Like savedViewAction for the views of the project overview. */
export async function projectViewAction(
  workspaceId: string,
  request: SavedViewRequest,
): Promise<SavedViewAnswer> {
  const actor = await currentActor();
  if (!actor) redirect(SIGN_IN_PATH);
  // Only one of the presentations below reaches the operations.
  type Shown = { presentation: ProjectViewPresentation };
  return answerViewRequest(
    {
      place: "den Workspace",
      presentations: PROJECT_VIEW_PRESENTATIONS,
      canBeShared: true,
      async readOptions(query) {
        const source = await loadProjectSource(actor, workspaceId);
        if (!source) return null;
        const options = readProjectView(query, source);
        delete options.view;
        delete options.presentation;
        return options;
      },
      create: (input) =>
        createProjectView(actor, workspaceId, input as typeof input & Shown),
      change: (viewId, change) =>
        changeProjectView(
          actor,
          workspaceId,
          viewId,
          change as typeof change & Partial<Shown>,
        ),
      remove: (viewId, version) =>
        removeProjectView(actor, workspaceId, viewId, version),
    },
    request,
  );
}
