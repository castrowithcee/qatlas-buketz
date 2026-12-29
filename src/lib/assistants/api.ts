import { getAuth } from "@/lib/auth/server";
import type { AssistantServer } from "./provider";

/** What Better Auth answers the app itself. Its plugins are there only with an AssistantServer, so their types are not. */
type AssistantApi = {
  oauth2Consent: (input: {
    headers: Headers;
    body: { accept: boolean; oauth_query: string };
  }) => Promise<{ url: string }>;
  verifyJWT: (input: {
    body: { token: string };
  }) => Promise<{ payload: Record<string, unknown> | null }>;
  getOAuthServerConfig: () => Promise<Record<string, unknown>>;
};

/** Null where no assistant can be connected, see assistantServer. */
export function assistantApi():
  (AssistantServer & { api: AssistantApi }) | null {
  const { api, assistants } = getAuth();
  return assistants && { ...assistants, api: api as unknown as AssistantApi };
}
