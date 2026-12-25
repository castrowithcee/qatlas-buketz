import { inTurn } from "@/app/_ui/in-turn";
import { basePath } from "@/lib/auth/routes";
import type { EmbeddedBase } from "./load";

export const PAGE_PARAM = "seite";
export const SHOWN_VIEW_PARAM = "ansicht";
/** The query of the address of the table that is shown in place of the view. */
export const QUERY_PARAM = "anzeige";

/** Null when the account does not see the base. */
export const fetchEmbedded = (
  workspaceId: string,
  baseId: string,
  asked: { pageId: string; viewId?: string; query: string | null },
  signal: AbortSignal,
): Promise<EmbeddedBase | null> =>
  inTurn(async () => {
    signal.throwIfAborted();
    const params = new URLSearchParams({
      [PAGE_PARAM]: asked.pageId,
      ...(asked.viewId && { [SHOWN_VIEW_PARAM]: asked.viewId }),
      ...(asked.query !== null && { [QUERY_PARAM]: asked.query }),
    });
    const response = await fetch(
      `${basePath(workspaceId, baseId)}/einbettung?${params}`,
      { signal },
    );
    if (response.status === 404) return null;
    // Signed out, the proxy leads to the sign-in page.
    if (!response.ok || response.redirected) {
      throw new Error(`The base answered ${response.status}`);
    }
    return (await response.json()) as EmbeddedBase;
  });
