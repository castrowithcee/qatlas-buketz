import type { SaveState } from "./save-state";

/** The one mark with this state below `scope`; throws like `getByText` without exactly one. */
export function saveMark(
  state: SaveState = "confirmed",
  scope: ParentNode = document.body,
) {
  const found = scope.querySelectorAll(`[data-save="${state}"]`);
  if (found.length !== 1) {
    throw new Error(`${found.length} save marks with state "${state}"`);
  }
  return found[0]!;
}
