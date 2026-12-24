"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import {
  BOARD_NAME_MAX_LENGTH,
  prepareBoardRestoration,
  prepareNamedBoardVersion,
  saveNamedBoardVersion,
  storeWrite,
} from "@/lib/boards";
import { BoardStateError } from "@/lib/boards/format";
import { ConversionError } from "@/lib/pages/collab";
import { boardVersions, type BoardVersionPart } from "./boards/history-data";
import { numberOf } from "./history/items";

// What the history of a board does. The operations check every right themselves.

export type BoardVersionAnswer = {
  status: "done" | "refused";
  message: string;
};

const refused = (message: string): BoardVersionAnswer => ({
  status: "refused",
  message,
});

const GONE = "Dieses Board oder diese Fassung gibt es hier nicht mehr.";
const MESSAGES: Record<string, string> = {
  forbidden: "Dafür fehlt dir die Berechtigung.",
  history_hidden: "Dafür fehlt dir die Berechtigung.",
  archived: "Der Ort ist archiviert. Nichts wurde geändert.",
  invalid: `Der Name fehlt oder ist länger als ${BOARD_NAME_MAX_LENGTH} Zeichen.`,
  board_too_large: "Das Board wäre damit zu groß. Nichts wurde geändert.",
};
const refusedAs = (status: string) => refused(MESSAGES[status] ?? GONE);

async function asActor(
  work: (actor: Actor) => Promise<BoardVersionAnswer>,
): Promise<BoardVersionAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return refused(SIGNED_OUT);
  try {
    return await work(actor);
  } catch (error) {
    if (error instanceof ConversionError) {
      return refused(
        "Hier wird gerade viel geändert. Versuche es gleich noch einmal.",
      );
    }
    if (error instanceof BoardStateError) {
      return refused(
        "Der Inhalt lässt sich nicht lesen. Nichts wurde geändert.",
      );
    }
    throw error;
  }
}

/** The versions before the one with the number `after`; null when they cannot be read. */
export async function olderBoardVersionsAction(
  boardId: string,
  after: string,
): Promise<BoardVersionPart | null> {
  const number = numberOf(after);
  const actor = await getSessionActor(await headers());
  return actor && number !== null
    ? boardVersions(actor, boardId, number)
    : null;
}

export async function saveBoardVersionAction(boardId: string, name: string) {
  return asActor(async (actor) => {
    const prepared = await prepareNamedBoardVersion(actor, boardId, name);
    if (prepared.status !== "prepared") return refusedAs(prepared.status);
    const saved = await saveNamedBoardVersion(actor, boardId, prepared.version);
    if (saved.status !== "saved") return refusedAs(saved.status);
    refresh();
    return {
      status: "done" as const,
      message: `Fassung „${saved.version.name}“ gespeichert.`,
    };
  });
}

export async function restoreBoardVersionAction(
  boardId: string,
  number: number,
) {
  return asActor(async (actor) => {
    const prepared = await prepareBoardRestoration(actor, boardId, number);
    if (prepared.status !== "prepared") return refusedAs(prepared.status);
    const result = await storeWrite(actor, boardId, prepared);
    if (result.status !== "stored") return refusedAs(result.status);
    refresh();
    return {
      status: "done" as const,
      message:
        "Die Fassung ist wiederhergestellt. Der vorherige Stand bleibt als Fassung erhalten.",
    };
  });
}
