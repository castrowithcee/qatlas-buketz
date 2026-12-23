"use server";

import { refresh } from "next/cache";
import {
  changeView,
  createView,
  removeView,
  type ChangeViewResult,
} from "@/lib/views";
import { PRESENTATIONS, type Presentation } from "@/lib/views/rules";
import { readProject } from "../project";
import { sessionActor } from "./data";
import { loadViewSource } from "./list-data";
import { readView } from "./view-options";

export type SavedViewRequest = { projectId: string } & (
  | {
      intent: "create";
      name: string;
      presentation: Presentation;
      /** The display options as the address writes them. */
      query: string;
    }
  | ({ viewId: string; version: number } & (
      | { intent: "rename"; name: string }
      | { intent: "save"; presentation: Presentation; query: string }
      | { intent: "move"; after: string | null }
      | { intent: "share" | "unshare" | "remove" }
    ))
);

export type SavedViewAnswer =
  /** viewId: the new view. left: the view is gone for this account. */
  | { ok: true; message: string; viewId?: string; left?: boolean }
  | { ok: false; message: string };

const MESSAGES = {
  invalid_name:
    "Der Name fehlt oder ist länger als 100 Zeichen. Korrigiere ihn und sende ihn erneut.",
  invalid:
    "Die Angaben sind nicht gültig. Lade die Seite neu und versuche es erneut.",
  invalid_options:
    "Die Anzeige nennt etwas, das es nicht mehr gibt. Lade die Seite neu und speichere erneut.",
  invalid_after:
    "Die Reihenfolge hat sich inzwischen geändert. Du siehst den aktuellen Stand, versuche es erneut.",
  version_conflict:
    "Die Ansicht wurde inzwischen geändert. Nichts wurde gespeichert, du siehst den aktuellen Stand. Sende deine Eingabe erneut, wenn sie noch passt.",
  not_found:
    "Diese Ansicht gibt es nicht mehr. Kopiere den Namen, wenn du ihn noch brauchst, und lade die Seite neu.",
  forbidden:
    "Dafür fehlt dir die Berechtigung. Speichere die Anzeige als eigene Ansicht oder wende dich an jemanden, der das Projekt verwaltet.",
  author_gone:
    "Das Teilen lässt sich nicht zurücknehmen, weil es das anlegende Konto nicht mehr gibt. Lösche die Ansicht, wenn sie niemand mehr braucht.",
};

const no = (status: keyof typeof MESSAGES): SavedViewAnswer => ({
  ok: false,
  message: MESSAGES[status],
});

/** Creating and removing leave the refresh to the client, which changes the address first. */
export async function savedViewAction(
  request: SavedViewRequest,
): Promise<SavedViewAnswer> {
  const actor = await sessionActor();
  const { projectId } = request;

  const optionsOf = async (query: string) => {
    const project = await readProject(actor, projectId);
    const loaded =
      project && (await loadViewSource(actor, project.workspaceId, projectId));
    if (!loaded) return null;
    const options = readView(new URLSearchParams(query), loaded.source);
    delete options.view;
    delete options.presentation;
    return options;
  };
  const content = async (input: {
    presentation: Presentation;
    query: string;
  }) => {
    if (!PRESENTATIONS.includes(input.presentation)) return null;
    const options = await optionsOf(String(input.query));
    return options && { presentation: input.presentation, options };
  };

  if (request.intent === "create") {
    const shown = await content(request);
    if (!shown) return no("invalid");
    const result = await createView(actor, projectId, {
      name: String(request.name),
      ...shown,
    });
    if (result.status === "not_found") return no("invalid");
    if (result.status !== "created") return no(result.status);
    return {
      ok: true,
      message: `Ansicht „${result.view.name}“ gespeichert.`,
      viewId: result.view.id,
    };
  }

  const { viewId, version } = request;
  if (!Number.isSafeInteger(version)) return no("invalid");

  if (request.intent === "remove") {
    const result = await removeView(actor, projectId, viewId, version);
    if (result.status === "removed") {
      return { ok: true, message: "Ansicht gelöscht.", left: true };
    }
    if (result.status === "version_conflict") refresh();
    return no(result.status);
  }

  let result: ChangeViewResult;
  if (request.intent === "rename") {
    result = await changeView(actor, projectId, viewId, {
      version,
      name: String(request.name),
    });
  } else if (request.intent === "save") {
    const shown = await content(request);
    if (!shown) return no("invalid");
    result = await changeView(actor, projectId, viewId, { version, ...shown });
  } else if (request.intent === "move") {
    const { after } = request;
    if (after !== null && typeof after !== "string") return no("invalid");
    result = await changeView(actor, projectId, viewId, { version, after });
  } else if (request.intent === "share" || request.intent === "unshare") {
    result = await changeView(actor, projectId, viewId, {
      version,
      shared: request.intent === "share",
    });
  } else return no("invalid");

  if (result.status !== "changed") {
    // Not for a missing view: the refresh would remove what the person entered.
    if (
      result.status === "version_conflict" ||
      result.status === "invalid_after"
    ) {
      refresh();
    }
    return no(result.status);
  }
  const { name, own, shared } = result.view;
  const done = {
    rename: `Ansicht in „${name}“ umbenannt.`,
    save: `Ansicht „${name}“ gespeichert.`,
    move: `Ansicht „${name}“ verschoben.`,
    share: `Ansicht „${name}“ ist für das Projekt geteilt.`,
    unshare: `Ansicht „${name}“ wird nicht mehr geteilt.`,
  }[request.intent];
  // Somebody else's view that is no longer shared cannot be shown any more.
  if (!own && !shared) return { ok: true, message: done, left: true };
  refresh();
  return { ok: true, message: done };
}
