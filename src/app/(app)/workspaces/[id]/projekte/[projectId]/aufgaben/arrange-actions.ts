"use server";

import { refresh } from "next/cache";
import {
  changeSection,
  createSection,
  moveTask,
  removeSection,
} from "@/lib/tasks";
import { sessionActor } from "./data";
import { END, FRONT, NO_SECTION } from "./move-target";

export type ArrangeState = {
  /** Counts the answers. */
  attempt: number;
  ok: boolean;
  message: string;
  /** What was asked for. */
  intent: string;
  /** The section or task it was asked for. */
  target: string;
  /** The entered name of a section that was not created. */
  name?: string;
} | null;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FORBIDDEN =
  "Dafür fehlt dir die Berechtigung. Wende dich an jemanden, der das Projekt verwaltet.";
const INVALID =
  "Die Angaben sind nicht gültig. Lade die Seite neu und versuche es erneut.";
const BAD_NAME =
  "Der Name fehlt oder ist zu lang. Korrigiere ihn und sende ihn erneut.";
const SECTION_GONE =
  "Diesen Abschnitt gibt es nicht mehr. Nichts wurde geändert, du siehst den aktuellen Stand. Wähle bei Bedarf einen anderen.";

/** Moves tasks, and creates, renames, moves and removes sections. */
export async function arrangeAction(
  previous: ArrangeState,
  form: FormData,
): Promise<ArrangeState> {
  const who = await sessionActor();
  const text = (name: string) => String(form.get(name) ?? "");
  const intent = text("intent");
  const projectId = text("projectId");
  const sectionId = text("sectionId");
  const taskId = text("taskId");
  const version = Number(text("version"));
  const name = text("name");
  const after = text("after");
  const answer = (ok: boolean, message: string): ArrangeState => ({
    attempt: (previous?.attempt ?? 0) + 1,
    ok,
    message,
    intent,
    target: intent === "move-task" ? taskId : sectionId,
    name: intent === "create-section" && !ok ? name : undefined,
  });
  const done = (message: string) => {
    refresh();
    return answer(true, message);
  };
  /** Shows the current state along with why nothing happened. */
  const outdated = (message: string) => {
    refresh();
    return answer(false, message);
  };

  if (!UUID.test(projectId)) return answer(false, INVALID);
  if (intent === "create-section") {
    const result = await createSection(who, projectId, { name });
    switch (result.status) {
      case "created":
        return done(`Abschnitt „${result.section.name}“ angelegt.`);
      case "invalid_name":
        return answer(false, BAD_NAME);
      default:
        return answer(false, FORBIDDEN);
    }
  }
  if (!Number.isSafeInteger(version) || version < 1) {
    return answer(false, INVALID);
  }

  if (intent === "move-task") {
    const section = text("section");
    if (
      !UUID.test(taskId) ||
      (section !== NO_SECTION && !UUID.test(section)) ||
      (after !== FRONT && after !== END && !UUID.test(after))
    ) {
      return answer(false, INVALID);
    }
    const result = await moveTask(who, projectId, taskId, {
      version,
      section: section === NO_SECTION ? null : section,
      // moveTask reads a missing after as "the end of a new section", null as "the front".
      after: after === END ? undefined : after === FRONT ? null : after,
    });
    switch (result.status) {
      case "moved":
        return done("Aufgabe verschoben.");
      case "version_conflict":
        return outdated(
          "Die Aufgabe wurde inzwischen verschoben. Nichts wurde geändert, du siehst den aktuellen Stand. Verschiebe sie bei Bedarf erneut.",
        );
      case "invalid_section":
        return outdated(SECTION_GONE);
      case "invalid_after":
        return outdated(
          "Die Liste hat sich inzwischen geändert. Nichts wurde verschoben, du siehst den aktuellen Stand. Versuche es bei Bedarf erneut.",
        );
      case "not_found":
        return outdated(
          "Die Aufgabe gibt es hier nicht mehr. Du siehst den aktuellen Stand.",
        );
      case "forbidden":
        return answer(false, FORBIDDEN);
    }
  }

  if (!UUID.test(sectionId)) return answer(false, INVALID);
  const conflict =
    "Der Abschnitt wurde inzwischen geändert. Nichts wurde geändert, du siehst den aktuellen Stand. Versuche es bei Bedarf erneut.";
  if (intent === "remove-section") {
    const result = await removeSection(who, projectId, sectionId, version);
    switch (result.status) {
      case "removed":
        return done("Abschnitt entfernt. Seine Aufgaben sind ohne Abschnitt.");
      case "version_conflict":
        return outdated(conflict);
      case "not_found":
        return outdated(SECTION_GONE);
      case "forbidden":
        return answer(false, FORBIDDEN);
    }
  }

  if (intent !== "rename-section" && intent !== "move-section") {
    return answer(false, INVALID);
  }
  if (intent === "move-section" && after !== FRONT && !UUID.test(after)) {
    return answer(false, INVALID);
  }
  const result = await changeSection(
    who,
    projectId,
    sectionId,
    intent === "rename-section"
      ? { version, name }
      : { version, after: after === FRONT ? null : after },
  );
  switch (result.status) {
    case "changed":
      return done(
        intent === "rename-section"
          ? `Abschnitt in „${result.section.name}“ umbenannt.`
          : `Abschnitt „${result.section.name}“ verschoben.`,
      );
    case "version_conflict":
      return outdated(conflict);
    case "invalid_name":
      return answer(false, BAD_NAME);
    case "not_found":
      // No refresh while renaming: it would remove the form together with the entered name.
      if (intent === "rename-section") {
        return answer(
          false,
          "Diesen Abschnitt gibt es nicht mehr. Kopiere den Namen, wenn du ihn noch brauchst, und lade die Seite neu.",
        );
      }
      return outdated(SECTION_GONE);
    case "invalid_after":
      return outdated(SECTION_GONE);
    case "forbidden":
      return answer(false, FORBIDDEN);
  }
}
