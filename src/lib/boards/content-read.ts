import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { fileContentPath } from "@/lib/auth/routes";
import { withActingAccount } from "@/lib/db";
import { selectRevision } from "./content-sql";
import {
  appStateOf,
  BoardDocument,
  renderSvg,
  viewOf,
  writeExcalidraw,
  type BoardElement,
  type BoardLook,
} from "./format";
import { UUID } from "./read";
import { checkHistory, selectVersion, type VersionRefusal } from "./versions";

/**
 * Reading what is on a board, now or in one of its versions. Everything here is the board as it is
 * shown. Throws a BoardStateError when what is stored cannot be read.
 */
export type OpenBoard = {
  look: BoardLook;
  /** Of the content, that of a version is the one it holds. */
  revision: number;
  /** From back to front. */
  elements: readonly BoardElement[];
};

/** The current content; null when the actor does not see the board. */
export async function openBoard(
  actor: Actor,
  boardId: string,
): Promise<OpenBoard | null> {
  if (!UUID.test(boardId)) return null;
  const stored = await withActingAccount(actor, (client) =>
    selectRevision(client, boardId),
  );
  if (!stored) return null;
  const { look, current: revision, updates } = stored;
  const elements = viewOf(BoardDocument.load(updates).all());
  return { look, revision, elements };
}

export async function openBoardVersion(
  actor: Actor,
  boardId: string,
  number: number,
): Promise<({ status: "ok" } & OpenBoard) | VersionRefusal> {
  if (!UUID.test(boardId)) return { status: "not_found" };
  const read = async (client: PoolClient) => {
    const access = await checkHistory(client, boardId);
    if (access.status !== "ok") return access;
    const version = await selectVersion(client, boardId, number);
    return version ?? { status: "not_found" as const };
  };
  const version = await withActingAccount(actor, read);
  if ("status" in version) return version;
  const { look, revision, elements } = version;
  return { status: "ok", look, revision, elements: viewOf(elements) };
}

/** As an `.excalidraw` file. Images name their file in the storage, their bytes are not in it. */
export const writeBoardFile = ({ elements, look }: OpenBoard): string =>
  writeExcalidraw(elements, appStateOf(look)).json;

/**
 * The same to be kept apart from this instance: without links and images, so nothing in it leads or
 * loads from anywhere.
 */
export const drawBoardAlone = ({ elements, look }: OpenBoard): string =>
  renderSvg(
    elements.map((element) => ({ ...element, link: null })),
    { background: look.background },
  );

/** As an SVG image. An image in it is loaded with the rights of whoever looks at it. */
export const drawBoard = ({ elements, look }: OpenBoard): string =>
  renderSvg(elements, {
    background: look.background,
    imageUrl: fileContentPath,
  });
