import { changeCursor } from "@/app/api/v1/workspaces/[workspaceId]/changes/cursor";
import { compose } from "./stack";

/** A cursor of the changes for a position that no answer has named. */
export function changeCursorAt(workspaceId: string, seq: number): string {
  process.env.BETTER_AUTH_SECRET = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  return changeCursor(workspaceId, seq);
}
