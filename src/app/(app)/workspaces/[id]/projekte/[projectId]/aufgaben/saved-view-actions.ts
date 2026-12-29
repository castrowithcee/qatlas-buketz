"use server";

import type { SavedViewAnswer, SavedViewRequest } from "@/app/_ui/saved-view";
import { answerViewRequest } from "@/app/_ui/saved-view-answer";
import { changeView, createView, removeView } from "@/lib/views";
import { PRESENTATIONS } from "@/lib/views/rules";
import { readProject } from "../project";
import { sessionActor } from "./data";
import { loadViewSource, withPeopleOf } from "./list-data";
import { readView } from "./view-options";

export async function savedViewAction(
  projectId: string,
  request: SavedViewRequest,
): Promise<SavedViewAnswer> {
  const actor = await sessionActor();
  return answerViewRequest(
    {
      place: "das Projekt",
      presentations: PRESENTATIONS,
      canBeShared: true,
      async readOptions(query) {
        const project = await readProject(actor, projectId);
        const loaded =
          project &&
          (await loadViewSource(actor, project.workspaceId, projectId));
        if (!loaded) return null;
        const options = readView(
          query,
          await withPeopleOf(actor, loaded.source, [query]),
        );
        delete options.view;
        delete options.presentation;
        return options;
      },
      create: (input) => createView(actor, projectId, input),
      change: (viewId, change) => changeView(actor, projectId, viewId, change),
      remove: (viewId, version) =>
        removeView(actor, projectId, viewId, version),
    },
    request,
  );
}
