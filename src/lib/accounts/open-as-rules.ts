/** Without server code, so client components can use it too. */

/** What a task or another item with an address opens as: beside the view, over it, or as a page. */
export const OPEN_AS = ["side", "popup", "whole"] as const;
export type OpenAs = (typeof OPEN_AS)[number];
export const DEFAULT_OPEN_AS: OpenAs = "side";
