import type { Actor } from "@/lib/auth/actor";
import { listBoardVersions, type BoardVersion } from "@/lib/boards";

const VERSIONS_PER_PART = 20;

export type BoardVersionItem = BoardVersion & { id: string };
export type BoardVersionPart = {
  items: BoardVersionItem[];
  next: string | null;
};

export const versionItem = (version: BoardVersion): BoardVersionItem => ({
  ...version,
  id: String(version.number),
});

/** Versions, the newest first. Null without the right to see them. */
export async function boardVersions(
  actor: Actor,
  boardId: string,
  after: number | null,
): Promise<(BoardVersionPart & { hidden: boolean }) | null> {
  const list = await listBoardVersions(actor, boardId, {
    descending: true,
    limit: VERSIONS_PER_PART,
    after,
  });
  return list.status === "ok"
    ? {
        items: list.items.map(versionItem),
        next: list.next === null ? null : String(list.next),
        hidden: list.hidden,
      }
    : null;
}
