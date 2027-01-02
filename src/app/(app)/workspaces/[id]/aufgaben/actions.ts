"use server";

import type { SavedViewAnswer, SavedViewRequest } from "@/app/_ui/saved-view";
import { answerViewRequest } from "@/app/_ui/saved-view-answer";
import { changeMyView, createMyView, removeMyView } from "@/lib/views/my-tasks";
import { PRESENTATIONS } from "@/lib/views/rules";
import { getInProjectLists, type Section } from "@/lib/tasks";
import {
  quickAddAction,
  type QuickAddState,
} from "../projekte/[projectId]/aufgaben/actions";
import {
  loadTaskForm,
  sessionActor,
} from "../projekte/[projectId]/aufgaben/data";
import {
  allSections,
  withPeopleOf,
} from "../projekte/[projectId]/aufgaben/list-data";
import type { Presets } from "../projekte/[projectId]/aufgaben/presets";
import type { QuickAddOptions } from "../projekte/[projectId]/aufgaben/values";
import { readProject } from "../projekte/[projectId]/project";
import { readView } from "../projekte/[projectId]/aufgaben/view-options";
import { loadMyTasks } from "./data";

/** Like savedViewAction for the views of "Meine Aufgaben", which cannot be shared. */
export async function myViewAction(
  workspaceId: string,
  request: SavedViewRequest,
): Promise<SavedViewAnswer> {
  const actor = await sessionActor();
  return answerViewRequest(
    {
      place: "das Projekt",
      presentations: PRESENTATIONS,
      canBeShared: false,
      async readOptions(query) {
        const loaded = await loadMyTasks(actor, workspaceId);
        if (!loaded) return null;
        const options = readView(
          query,
          await withPeopleOf(actor, loaded.source, [query]),
        );
        delete options.view;
        delete options.presentation;
        return options;
      },
      create: (input) => createMyView(actor, workspaceId, input),
      async change(viewId, change) {
        const result = await changeMyView(actor, workspaceId, viewId, change);
        return result.status === "changed"
          ? {
              status: "changed",
              view: { name: result.view.name, own: true, shared: false },
            }
          : result;
      },
      remove: (viewId, version) =>
        removeMyView(actor, workspaceId, viewId, version),
    },
    request,
  );
}

export type MyTaskForm =
  | {
      status: "ok";
      options: QuickAddOptions;
      sections: Section[];
      presets: Presets;
    }
  /** Also for a project the account does not see. */
  | { status: "refused" };

/** What the form for a new task of the account needs of the chosen project. */
export async function myTaskFormAction(
  workspaceId: string,
  projectId: string,
  /** What a group or filter over several projects names; its status and type can be of another list. */
  presets: Presets = {},
): Promise<MyTaskForm> {
  const actor = await sessionActor();
  const data = await loadTaskForm(
    actor,
    String(workspaceId),
    String(projectId),
    null,
  );
  if (!data?.canEdit || data.project.archived) return { status: "refused" };
  const sections = await allSections(actor, String(projectId));
  if (!sections) return { status: "refused" };
  // The task goes to the account, so there is nobody to choose.
  const options = { ...data.quickAdd, assignees: undefined };
  const found = await getInProjectLists(actor, String(projectId), presets);
  const own = { ...presets };
  for (const name of ["status", "type"] as const) {
    if (!(name in own)) continue;
    if (found[name]) own[name] = found[name];
    else delete own[name];
  }
  return { status: "ok", options, sections, presets: own };
}

/** Like quickAddAction, which checks the project, for a task assigned to the account. */
export async function addMyTaskAction(
  previous: QuickAddState,
  form: FormData,
): Promise<QuickAddState> {
  const actor = await sessionActor();
  const project = await readProject(actor, String(form.get("projectId") ?? ""));
  if (project?.archived) {
    return {
      attempt: (previous?.attempt ?? 0) + 1,
      tone: "error",
      message:
        "Das Projekt ist archiviert. Nichts wurde angelegt. Wähle ein anderes Projekt.",
      values: Object.fromEntries(
        [...new Set(form.keys())].map((name) => [
          name,
          form.getAll(name).map(String),
        ]),
      ),
    };
  }
  form.set("assignee", actor.accountId);
  return quickAddAction(previous, form);
}
