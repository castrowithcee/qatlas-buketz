import { inTurn } from "@/app/_ui/in-turn";
import { basePath } from "@/lib/auth/routes";
import type { ShownForm } from "@/lib/apps";
import type { ShownButton } from "@/lib/bases";
import type { EmbeddedBase } from "./load";

export const PAGE_PARAM = "seite";
export const SHOWN_VIEW_PARAM = "ansicht";
/** The query of the address of the table that is shown in place of the view. */
export const QUERY_PARAM = "anzeige";
export const FORM_PARAM = "formular";
export const FIELD_PARAM = "feld";
export const ENTRY_PARAM = "eintrag";

/** A form in a block of a page, for whoever is signed in. */
export type EmbeddedForm = ShownForm & { accountId: string };

/** Null when the account does not see the base. */
export const fetchEmbedded = (
  workspaceId: string,
  baseId: string,
  asked: { pageId: string; viewId?: string; query: string | null },
  signal: AbortSignal,
): Promise<EmbeddedBase | null> =>
  fetchShown(
    `${basePath(workspaceId, baseId)}/einbettung`,
    {
      [PAGE_PARAM]: asked.pageId,
      ...(asked.viewId && { [SHOWN_VIEW_PARAM]: asked.viewId }),
      ...(asked.query !== null && { [QUERY_PARAM]: asked.query }),
    },
    signal,
  );

export const fetchForm = (
  workspaceId: string,
  baseId: string,
  asked: { pageId: string; formId: string },
  signal: AbortSignal,
): Promise<EmbeddedForm | null> =>
  fetchShown(
    `${basePath(workspaceId, baseId)}/einbettung/formular`,
    { [PAGE_PARAM]: asked.pageId, [FORM_PARAM]: asked.formId },
    signal,
  );

export const fetchButton = (
  workspaceId: string,
  baseId: string,
  asked: { fieldId: string; entryId: string },
  signal: AbortSignal,
): Promise<ShownButton | null> =>
  fetchShown(
    `${basePath(workspaceId, baseId)}/einbettung/knopf`,
    { [FIELD_PARAM]: asked.fieldId, [ENTRY_PARAM]: asked.entryId },
    signal,
  );

const fetchShown = <T>(
  path: string,
  params: Record<string, string>,
  signal: AbortSignal,
): Promise<T | null> =>
  inTurn(async () => {
    signal.throwIfAborted();
    const response = await fetch(`${path}?${new URLSearchParams(params)}`, {
      signal,
    });
    if (response.status === 404) return null;
    // Signed out, the proxy leads to the sign-in page.
    if (!response.ok || response.redirected) {
      throw new Error(`The base answered ${response.status}`);
    }
    return (await response.json()) as T;
  });
