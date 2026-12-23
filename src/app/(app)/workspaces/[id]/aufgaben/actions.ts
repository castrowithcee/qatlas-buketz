"use server";

import { refresh } from "next/cache";
import { changeMyView, createMyView, removeMyView } from "@/lib/views/my-tasks";
import { PRESENTATIONS, type Presentation } from "@/lib/views/rules";
import { sessionActor } from "../projekte/[projectId]/aufgaben/data";
import { refusal } from "../projekte/[projectId]/aufgaben/saved-view";
import type {
  SavedViewAnswer,
  SavedViewRequest,
} from "../projekte/[projectId]/aufgaben/saved-view-actions";
import { readView } from "../projekte/[projectId]/aufgaben/view-options";
import { loadMyTasks } from "./data";

/** Like savedViewAction for the views of "Meine Aufgaben", which cannot be shared. */
export async function myViewAction(
  workspaceId: string,
  request: SavedViewRequest,
): Promise<SavedViewAnswer> {
  const actor = await sessionActor();
  const content = async (input: {
    presentation: Presentation;
    query: string;
  }) => {
    const loaded = await loadMyTasks(actor, workspaceId);
    if (!loaded || !PRESENTATIONS.includes(input.presentation)) return null;
    const options = readView(
      new URLSearchParams(String(input.query)),
      loaded.source,
    );
    delete options.view;
    delete options.presentation;
    return { presentation: input.presentation, options };
  };

  if (request.intent === "create") {
    const shown = await content(request);
    if (!shown) return refusal("invalid");
    const result = await createMyView(actor, workspaceId, {
      name: String(request.name),
      ...shown,
    });
    if (result.status === "not_found") return refusal("invalid");
    if (result.status !== "created") return refusal(result.status);
    return {
      ok: true,
      message: `Ansicht „${result.view.name}“ gespeichert.`,
      viewId: result.view.id,
    };
  }

  const viewId = String(request.viewId);
  const { version } = request;
  if (!Number.isSafeInteger(version)) return refusal("invalid");

  if (request.intent === "remove") {
    const result = await removeMyView(actor, workspaceId, viewId, version);
    if (result.status === "removed") {
      return { ok: true, message: "Ansicht gelöscht.", left: true };
    }
    if (result.status === "version_conflict") refresh();
    return refusal(result.status);
  }

  let change: Parameters<typeof changeMyView>[3];
  if (request.intent === "rename") {
    change = { version, name: String(request.name) };
  } else if (request.intent === "save") {
    const shown = await content(request);
    if (!shown) return refusal("invalid");
    change = { version, ...shown };
  } else if (request.intent === "move") {
    const { after } = request;
    if (after !== null && typeof after !== "string") return refusal("invalid");
    change = { version, after };
  } else return refusal("invalid");

  const result = await changeMyView(actor, workspaceId, viewId, change);
  if (result.status !== "changed") {
    // Not for a missing view: the refresh would remove what the person entered.
    if (
      result.status === "version_conflict" ||
      result.status === "invalid_after"
    ) {
      refresh();
    }
    return refusal(result.status);
  }
  refresh();
  const done = {
    rename: "umbenannt",
    save: "gespeichert",
    move: "verschoben",
  }[request.intent];
  return { ok: true, message: `Ansicht „${result.name}“ ${done}.` };
}
