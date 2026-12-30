import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { readAuthEnv } from "./config";
import { CONNECT_ASSISTANT_PATH } from "./routes";

/**
 * Where the sign-in leads when it was asked for by an assistant: back to the page that connects, with the query as it
 * came. Null unless Qatlas One signed that query and it still holds, so that nobody chooses where a sign-in leads.
 */
export async function connectPathFor(query: string): Promise<string | null> {
  return (await verifyOAuthQueryParams(query, readAuthEnv().secret))
    ? `${CONNECT_ASSISTANT_PATH}?${query}`
    : null;
}
