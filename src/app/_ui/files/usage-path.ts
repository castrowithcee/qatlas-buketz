import {
  baseAppPath,
  baseEntryPath,
  basePath,
  boardPath,
  pagePath,
  projectPath,
  taskPath,
  teamspacePath,
} from "@/lib/auth/routes";
import type { FileUse } from "@/lib/files/dispensable";

/** Null where the object has no address of its own. */
export function usagePath(
  workspaceId: string,
  {
    kind,
    id,
    placeKind,
    placeId,
    tableId,
  }: Pick<FileUse, "kind" | "id" | "placeKind" | "placeId" | "tableId">,
): string | null {
  if (tableId) return baseEntryPath(workspaceId, placeId, tableId, id);
  if (kind === "task") return taskPath(workspaceId, placeId, id);
  if (kind === "app") return baseAppPath(workspaceId, id);
  if (kind === "base") return basePath(workspaceId, id);
  if (kind === "project") return projectPath(workspaceId, id);
  if (kind === "teamspace") return teamspacePath(workspaceId, id);
  // Neither a page nor a board lies in a base.
  if (placeKind === "base") return null;
  const place = { kind: placeKind, id: placeId };
  if (kind === "page") return pagePath(workspaceId, place, id);
  return boardPath(workspaceId, place, id);
}
