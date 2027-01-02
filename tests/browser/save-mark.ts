import type { Locator, Page } from "@playwright/test";

/** local: kept on this device; saving: on its way; confirmed: the server has it; failed: not accepted. */
type SaveState = "local" | "saving" | "confirmed" | "failed";

/**
 * What tells the state of an input below `scope`. Nothing of it is seen while all goes well, so
 * wait for it with `toBeAttached`.
 */
export const saveMark = (
  scope: Page | Locator,
  state: SaveState = "confirmed",
) => scope.locator(`[data-save="${state}"]`);

/** Said for a moment once everything is saved after trouble, also by a sheet over the page. */
export const restored = (page: Page) =>
  page.getByText("Wieder verbunden, alles ist gespeichert.").first();

/** For what has to hold on a computer and on a phone. */
export const SCREENS = [
  { screen: "a computer", size: { width: 1280, height: 720 } },
  { screen: "a phone", size: { width: 375, height: 740 } },
] as const;
