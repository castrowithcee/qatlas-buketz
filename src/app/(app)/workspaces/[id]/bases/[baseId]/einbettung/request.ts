import { basePath } from "@/lib/auth/routes";
import type { EmbeddedBase } from "./load";

export const PAGE_PARAM = "seite";
export const SHOWN_VIEW_PARAM = "ansicht";
/** The query of the address of the table that is shown in place of the view. */
export const QUERY_PARAM = "anzeige";

/** The blocks of a page do not take all connections of the browser and the server at once. */
const AT_ONCE = 3;
let running = 0;
const waiting: (() => void)[] = [];

async function inTurn<T>(run: () => Promise<T>): Promise<T> {
  // Whoever ends hands its turn on.
  if (running >= AT_ONCE) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else running++;
  try {
    return await run();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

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
