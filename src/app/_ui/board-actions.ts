"use server";

import { createHash } from "node:crypto";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import {
  BOARD_NAME_MAX_LENGTH,
  changeBoard,
  createBoard,
  deleteBoard,
  duplicateBoard,
  getBoard,
  moveBoard,
  prepareDuplicate,
  previewBoardMove,
  restoreBoard,
  type BoardPlace,
} from "@/lib/boards";
import type { BoardLook } from "@/lib/boards/format/look";
import { discardCopies } from "@/lib/files";
import { ConversionError } from "@/lib/pages/collab";
import { listRestoreTargets, type RestoreTarget } from "@/lib/search";
import { listGuestLinks } from "@/lib/shares";
import { COPY_ONLY, type CopyOffer } from "./copy-instead";
import { seenFiles, shownFiles, type ShownFiles } from "./moving-files";
import { StorageLimitError } from "@/lib/db/storage-limit";
import { STORAGE_LIMIT_MESSAGE } from "./storage-limit-text";

// What the interface does with boards. The operations check every right themselves.

type Refused = { status: "refused"; message: string };

const NAME = "Neues Board";
const MESSAGES = {
  not_found: "Dieses Board gibt es nicht mehr, oder du siehst es nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  archived: "Der Ort ist archiviert. Nichts wurde geändert.",
  place_not_found:
    "Dorthin geht es nicht mehr, weil es den Ort nicht mehr gibt.",
  place_forbidden: "Dort darfst du nicht bearbeiten.",
  copy_only: `${COPY_ONLY} Nichts wurde verschoben.`,
  invalid: `Der Name fehlt oder ist länger als ${BOARD_NAME_MAX_LENGTH} Zeichen.`,
  version_conflict:
    "Das Board wurde inzwischen geändert. Versuche es noch einmal.",
  too_much_to_copy:
    "Es sind zu viele oder zu große Dateien, um sie auf einmal zu kopieren.",
  pages_unchangeable: "Die Dateien ließen sich nicht übernehmen.",
  copy_failed: "Die Dateien ließen sich nicht kopieren. Versuche es erneut.",
  busy: "Hier wird gerade viel geändert. Versuche es gleich noch einmal.",
} as const;

const refused = (status: string): Refused => ({
  status: "refused",
  message: MESSAGES[status as keyof typeof MESSAGES] ?? MESSAGES.not_found,
});

/** What was changed shows in every list of the page. */
function done<T>(answer: T): T {
  refresh();
  return answer;
}

/** Runs what needs a signed in account. */
async function asActor<T>(
  work: (actor: Actor) => Promise<T>,
): Promise<T | Refused> {
  const actor = await getSessionActor(await headers());
  if (!actor) return { status: "refused", message: SIGNED_OUT };
  try {
    return await work(actor);
  } catch (error) {
    if (error instanceof ConversionError) return refused("busy");
    if (error instanceof StorageLimitError) {
      return { status: "refused", message: STORAGE_LIMIT_MESSAGE };
    }
    throw error;
  }
}

export async function createBoardAction(place: BoardPlace, name = NAME) {
  return asActor(async (actor) => {
    const result = await createBoard(actor, place, { name });
    return result.status === "created"
      ? done({
          status: "created" as const,
          id: result.board.id,
          version: result.board.version,
        })
      : refused(result.status);
  });
}

export async function renameBoardAction(
  id: string,
  version: number,
  name: string,
) {
  return asActor(async (actor) => {
    const result = await changeBoard(actor, id, { version, name });
    return result.status === "changed"
      ? done({ status: "done" as const })
      : refused(result.status);
  });
}

const ATTEMPTS = 3;

/** Background and grid as they were set on the surface, whatever else changed meanwhile. */
export async function setBoardLookAction(
  id: string,
  change: Partial<BoardLook>,
) {
  return asActor(async (actor) => {
    const { background, gridSize, gridEnabled } = change;
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const board = await getBoard(actor, id, ["version"]);
      if (!board) return refused("not_found");
      const result = await changeBoard(actor, id, {
        version: board.version!,
        ...(background !== undefined && { background }),
        ...(gridSize !== undefined && { gridSize }),
        ...(gridEnabled !== undefined && { gridEnabled }),
      });
      if (result.status === "changed") return done({ status: "done" as const });
      if (result.status !== "version_conflict") return refused(result.status);
    }
    return refused("busy");
  });
}

/** Without a target in its own place, where the copy needs another name. */
export async function duplicateBoardAction(id: string, target?: BoardPlace) {
  return asActor(async (actor) => {
    const board = await getBoard(actor, id, ["name"]);
    if (!board) return refused("not_found");
    const suffix = " (Kopie)";
    const name = `${board.name!.slice(0, BOARD_NAME_MAX_LENGTH - suffix.length).trim()}${suffix}`;
    const prepared = await prepareDuplicate(
      actor,
      id,
      target ? { target } : { name },
    );
    if (prepared.status !== "prepared") return refused(prepared.status);
    try {
      const result = await duplicateBoard(actor, prepared);
      return result.status === "created"
        ? done({ status: "created" as const, id: result.board.id })
        : refused(result.status);
    } finally {
      await discardCopies(actor, prepared.copies);
    }
  });
}

export async function deleteBoardAction(id: string, version: number) {
  return asActor(async (actor) => {
    const result = await deleteBoard(actor, id, version);
    return result.status === "deleted"
      ? done({ status: "done" as const, version: result.board.version })
      : refused(result.status);
  });
}

export async function restoreBoardAction(id: string, version: number) {
  return asActor(async (actor) => {
    const result = await restoreBoard(actor, id, version);
    return result.status === "restored"
      ? done({ status: "done" as const })
      : refused(result.status);
  });
}

export type BoardTarget = RestoreTarget & {
  kind: Exclude<RestoreTarget["kind"], "base">;
};

/** The other places of the workspace that the board can go to. */
export async function boardTargetsAction(
  workspaceId: string,
  placeId: string,
): Promise<{ status: "ok"; places: BoardTarget[] } | Refused> {
  return asActor(async (actor) => {
    const places = await listRestoreTargets(actor, workspaceId);
    return {
      status: "ok" as const,
      places: places.filter(
        (place): place is BoardTarget =>
          place.id !== placeId && place.kind !== "base",
      ),
    };
  });
}

export type BoardMovePreview = {
  status: "preview";
  /** Stands for what is shown, to be confirmed as such. */
  seen: string;
  newReaders: {
    id: string;
    name: string;
    roleName: string;
    external: boolean;
  }[];
  losingReaders: BoardMovePreview["newReaders"];
  files: ShownFiles;
  /** That let guests in and end with the move. Null: not for this account to know. */
  guestLinks: number | null;
};

async function previewOf(
  actor: Actor,
  id: string,
  target: BoardPlace,
): Promise<BoardMovePreview | CopyOffer | Refused> {
  const result = await previewBoardMove(actor, id, target);
  if (result.status === "copy_only") {
    return { status: "copy", newReaders: result.newReaders };
  }
  if (result.status !== "ok") return refused(result.status);
  const { newReaders, losingReaders } = result;
  const files = shownFiles(result.files);
  const guests = await listGuestLinks(actor, id);
  const guestLinks =
    guests.status === "ok"
      ? guests.links.filter(({ isExpired }) => !isExpired).length
      : null;
  const shown = JSON.stringify([
    target.id,
    newReaders.map((reader) => reader.id).sort(),
    losingReaders.map((reader) => reader.id).sort(),
    seenFiles(files),
    guestLinks,
  ]);
  return {
    status: "preview",
    seen: createHash("sha256").update(shown).digest("base64url"),
    newReaders,
    losingReaders,
    files,
    guestLinks,
  };
}

export async function previewBoardMoveAction(id: string, target: BoardPlace) {
  return asActor((actor) => previewOf(actor, id, target));
}

/** `seen`: the preview that is confirmed. The way back after a move has none. */
export async function moveBoardAction({
  id,
  version,
  target,
  seen,
  copyLeft,
}: {
  id: string;
  version: number;
  target: BoardPlace;
  seen?: string;
  copyLeft?: boolean;
}) {
  return asActor(async (actor) => {
    if (seen !== undefined) {
      const preview = await previewOf(actor, id, target);
      if (preview.status !== "preview") return preview;
      if (preview.seen !== seen) return preview;
    }
    const result = await moveBoard(actor, id, target, version, { copyLeft });
    return result.status === "moved"
      ? done({ status: "done" as const, version: result.board.version })
      : refused(result.status);
  });
}
