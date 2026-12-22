import { changeCursorSchema } from "@/lib/api/endpoints/sync";
import { errors } from "@/lib/api/errors";
import { decodeCursor, encodeCursor } from "@/lib/api/query";

/** The position a cursor stands for; refuses one of another workspace. */
export function readChangeCursor(
  cursor: string,
  workspaceId: string,
  parameter: string,
): number {
  const position = decodeCursor(cursor, changeCursorSchema, parameter);
  if (position.workspaceId !== workspaceId.toLowerCase()) {
    throw errors.invalidRequest(
      "The cursor belongs to another workspace.",
      parameter,
      `Use the cursor of this workspace or call without '${parameter}'.`,
    );
  }
  return position.seq;
}

export function changeCursor(workspaceId: string, seq: number): string {
  return encodeCursor({ workspaceId: workspaceId.toLowerCase(), seq });
}
