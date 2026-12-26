import { appDraftDataPath } from "@/lib/auth/routes";
import { readAppData } from "../apps/api-data";
import type { AppData } from "../apps/data";

/** What the blocks of one page of the stored draft show in the editor. It only reads. */
export const draftAppData = (
  workspaceId: string,
  appId: string,
  pageId: string,
  editableNote = "In der App änderbar. Im Editor wird nur gelesen.",
  lockedNote = "Im Editor wird nichts gesendet oder ausgelöst.",
): AppData => ({
  ...readAppData(`${appDraftDataPath(workspaceId, appId)}/pages/${pageId}`),
  editableNote,
  lockedNote,
});
