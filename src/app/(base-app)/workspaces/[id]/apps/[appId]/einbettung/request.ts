import { inTurn } from "@/app/_ui/in-turn";
import type { AppPerson, OpenApp } from "@/lib/apps";
import { baseAppEmbeddedPath } from "@/lib/auth/routes";

/** An app in a block of a page, with its address and whoever is signed in. */
export type EmbeddedApp = {
  app: OpenApp;
  address: string;
  account: AppPerson;
};

/** Null when the account may not open the app, whatever the reason. */
export const fetchEmbeddedApp = (
  workspaceId: string,
  appId: string,
  signal: AbortSignal,
): Promise<EmbeddedApp | null> =>
  inTurn(async () => {
    signal.throwIfAborted();
    const response = await fetch(baseAppEmbeddedPath(workspaceId, appId), {
      signal,
    });
    if (response.status === 404) return null;
    // Signed out, the proxy leads to the sign-in page.
    if (!response.ok || response.redirected) {
      throw new Error(`The app answered ${response.status}`);
    }
    return (await response.json()) as EmbeddedApp;
  });
