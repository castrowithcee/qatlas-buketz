import { randomUUID } from "node:crypto";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { PoolClient } from "pg";
import { readAuthEnv } from "@/lib/auth/config";
import { withActingAccount } from "@/lib/db";
import { errorFields, log } from "@/lib/log";
import {
  addToken,
  changeToken,
  humanAccount,
  revokeToken,
  SUMMARY_COLUMNS,
  UUID,
  type ApiTokenSummary,
  type Based,
  type ChangeApiTokenResult,
  type Denied,
  type InputRefusal,
  type RevokeApiTokenResult,
  type TokenInput,
} from "@/lib/tokens";
import type { TokenLevels } from "@/lib/tokens/levels";
import { normalizeTokenName } from "@/lib/tokens/name";
import type { ScopeRefusal } from "@/lib/tokens/scope";
import { assistantApi } from "./api";
import { assistantOf, type Assistant } from "./catalog";
import { consentTo } from "./provider";

/**
 * Connections of a person with assistants such as Claude. A connection is a token of one of their agents, so what it may
 * do is stored, checked, counted and logged as for every token. It has no value that could be copied: the assistant gets
 * access of its own (provider.ts), which holds as long as the connection.
 *
 * A connection has a name of its own, the label of the token, which starts as that of the assistant. It tells the
 * connections of one assistant apart; the agent keeps its name.
 *
 * Everybody who consents gets a new connection, also with an assistant they are connected to: the same one runs on
 * several devices, and none of them ends the others. One that has ended leaves its agent to the next.
 */

type AssistantName = Pick<Assistant, "name" | "provider" | "key">;

/** `name` is its own; the empty prefix of the token says nothing here. */
export type Connection = ApiTokenSummary & {
  /** Null once this version does not know it any more. Then it has no access either. */
  assistant: AssistantName | null;
};

const nameOf = (clientId: string): AssistantName | null => {
  const known = assistantOf(clientId);
  return (
    known && { name: known.name, provider: known.provider, key: known.key }
  );
};

type AskedConnection = { clientId: string } & AssistantName;

/** Null for a request that Qatlas One did not hand to the page like this, or longer than an hour ago. */
async function readAsked(
  request: string,
): Promise<(AskedConnection & { redirectUri: string }) | null> {
  if (!(await verifyOAuthQueryParams(request, readAuthEnv().secret))) {
    return null;
  }
  const asked = new URLSearchParams(request);
  const clientId = asked.get("client_id");
  const redirectUri = asked.get("redirect_uri");
  const assistant = clientId && nameOf(clientId);
  return assistant && redirectUri
    ? { clientId, redirectUri, ...assistant }
    : null;
}

export type ConnectionRequest = {
  assistant: AssistantName;
  /** Where the browser goes with the answer. */
  redirectUri: string;
};

/**
 * What the signed-in person is asked for on the page that connects. `request` is the query the page was opened with, as
 * it came: whoever changes it has none.
 */
export async function readConnectionRequest(
  headers: Headers,
  request: string,
): Promise<
  | { status: "ok"; request: ConnectionRequest }
  | { status: Denied | "unavailable" | "invalid_request" }
> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  if (!assistantApi()) return { status: "unavailable" };
  const asked = await readAsked(request);
  if (!asked) return { status: "invalid_request" };
  const { name, provider, key, redirectUri } = asked;
  return {
    status: "ok",
    request: { assistant: { name, provider, key }, redirectUri },
  };
}

/** Of a token, but with levels, and by default without personal areas and further rights. */
export type ConnectionInput = Omit<
  TokenInput,
  "name" | "readOnly" | "expiry"
> & {
  levels: TokenLevels;
  /** Of the connection. Without one it is called as its assistant. */
  name?: string;
};

const inputOf = <T extends ConnectionInput>(input: T) => ({
  ...input,
  // It ends when nobody uses it.
  expiry: undefined,
  rights: {
    ...(input.rights ?? { delete: false, export: false, import: false }),
    automate: false,
  },
  excludesPersonal: input.excludesPersonal ?? true,
});

/** The one of an ended connection with the same assistant, so that it goes on under its name. */
async function agentToGoOn(
  client: PoolClient,
  accountId: string,
  clientId: string,
): Promise<string | null> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT a.id FROM agent a
      WHERE a.user_id = $1 AND a.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM api_token t WHERE t.agent_id = a.id AND t.client_id = $2)
        AND NOT EXISTS (SELECT 1 FROM api_token t WHERE t.agent_id = a.id AND t.revoked_at IS NULL)
      ORDER BY a.created_at DESC, a.id LIMIT 1`,
    [accountId, clientId],
  );
  return rows[0]?.id ?? null;
}

/** Only the session goes on: Better Auth writes into the headers it gets. */
const cookiesOf = (headers: Headers) =>
  new Headers({ cookie: headers.get("cookie") ?? "" });

export type ApproveConnectionResult =
  /** The browser has to go to `url`, which the assistant waits at. */
  | { status: "connected"; connectionId: string; url: string }
  | InputRefusal
  | {
      status:
        | Denied
        | ScopeRefusal
        | "unavailable"
        | "invalid_request"
        | "limit_reached"
        /** A chosen workspace keeps the assistant out. */
        | "blocked_assistant"
        /** The assistant could not be told. Nothing is connected. */
        | "failed";
    };

/** The signed-in person lets the assistant of the request in, with what they chose. */
export async function approveConnection(
  headers: Headers,
  request: string,
  input: ConnectionInput,
): Promise<ApproveConnectionResult> {
  const server = assistantApi();
  if (!server) return { status: "unavailable" };
  const asked = await readAsked(request);
  if (!asked) return { status: "invalid_request" };
  const { clientId, name, key } = asked;
  const own = input.name === undefined ? name : normalizeTokenName(input.name);
  if (!own) return { status: "invalid_name" };
  const added = await addToken(
    headers,
    // Of a new agent.
    { ...inputOf(input), name },
    // Not the hash of anything, so no value is the one of the connection. The database takes nothing else.
    {
      hash: `assistant:${randomUUID()}`,
      prefix: "",
      clientId,
      assistant: key,
      label: own,
    },
    (client, accountId) => agentToGoOn(client, accountId, clientId),
  );
  if (added.status === "agent_not_found") return { status: "failed" };
  if (added.status !== "created") return added;
  const connectionId = added.summary.id;
  try {
    const { url } = await consentTo(connectionId, () =>
      server.api.oauth2Consent({
        headers: cookiesOf(headers),
        body: { accept: true, oauth_query: request },
      }),
    );
    if (new URL(url, server.issuer).searchParams.has("code")) {
      return { status: "connected", connectionId, url };
    }
    log("warn", "assistant not connected", { assistant: name });
  } catch (error) {
    log("warn", "assistant not connected", {
      assistant: name,
      ...errorFields(error),
    });
  }
  await revokeToken(headers, connectionId, true);
  return { status: "failed" };
}

export type DenyConnectionResult =
  | { status: "denied"; url: string }
  | { status: Denied | "unavailable" | "invalid_request" };

/** Tells the assistant of the request that it does not get in. */
export async function denyConnection(
  headers: Headers,
  request: string,
): Promise<DenyConnectionResult> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  const server = assistantApi();
  if (!server) return { status: "unavailable" };
  if (!(await readAsked(request))) return { status: "invalid_request" };
  const { url } = await server.api.oauth2Consent({
    headers: cookiesOf(headers),
    body: { accept: false, oauth_query: request },
  });
  return { status: "denied", url };
}

export type ListConnectionsResult =
  { status: "ok"; connections: Connection[] } | { status: Denied };

/** Those of the signed-in account, newest first, ended ones included. */
export async function listConnections(
  headers: Headers,
): Promise<ListConnectionsResult> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  return withActingAccount(who.actor, async (client) => {
    const { rows } = await client.query<ApiTokenSummary & { clientId: string }>(
      `SELECT ${SUMMARY_COLUMNS}, t.client_id AS "clientId" FROM api_token t
        WHERE t.user_id = $1 AND t.client_id IS NOT NULL
        ORDER BY t.created_at DESC, t.id`,
      [who.actor.accountId],
    );
    return {
      status: "ok" as const,
      connections: rows.map(({ clientId, ...token }) => ({
        ...token,
        assistant: nameOf(clientId),
      })),
    };
  });
}

/** As changeApiToken: more than before only what the person has confirmed. Counts from the next call on. */
export const changeConnection = (
  headers: Headers,
  connectionId: string,
  input: Omit<ConnectionInput, "name"> & Based,
): Promise<ChangeApiTokenResult> =>
  changeToken(headers, connectionId, { ...inputOf(input), name: null }, true);

export type RenameConnectionResult = {
  /** not_found also for one that has ended, which does not change any more. */
  status: "renamed" | "invalid_name" | "not_found" | Denied;
};

/** Changes the name of a working connection of the signed-in account, and nothing else. */
export async function renameConnection(
  headers: Headers,
  connectionId: string,
  name: string,
): Promise<RenameConnectionResult> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  const own = normalizeTokenName(name);
  if (!own) return { status: "invalid_name" };
  if (!UUID.test(connectionId)) return { status: "not_found" };
  return withActingAccount(who.actor, async (client) => {
    const renamed = await client.query(
      `UPDATE api_token SET label = $3
        WHERE id = $1 AND user_id = $2 AND client_id IS NOT NULL AND revoked_at IS NULL`,
      [connectionId, who.actor.accountId, own],
    );
    return { status: renamed.rowCount === 1 ? "renamed" : "not_found" };
  });
}

/** Ends the access of the assistant with the next call, also what would renew it. */
export const endConnection = (
  headers: Headers,
  connectionId: string,
): Promise<RevokeApiTokenResult> => revokeToken(headers, connectionId, true);
