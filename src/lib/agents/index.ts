import type { PoolClient } from "pg";
import { withActingAccount } from "@/lib/db";
import {
  humanAccount,
  lockAccountTokens,
  UUID,
  type Denied,
} from "@/lib/tokens";
import { normalizeAgentDescription, normalizeAgentName } from "./text";

/**
 * Agents of an account. An agent has a name and tokens (src/lib/tokens) but no rights of its own: those of the token it
 * comes with apply. It stays the same when its tokens are replaced. Managing them is management of the account like that
 * of the tokens: only the person may do it in a session. Nobody learns here of the agents of others.
 */

/** Not deleted ones per account; a bound against runaway creation, not a security limit. */
export const MAX_AGENTS = 200;

export type AgentSummary = {
  id: string;
  /** Unique among those of the account that are not deleted, in upper or lower case. */
  name: string;
  /** What it is for, one line, may be empty. */
  description: string;
  createdAt: Date;
};

const COLUMNS = `a.id, a.name, a.description, a.created_at AS "createdAt"`;

export type ListAgentsResult =
  { status: "ok"; agents: AgentSummary[] } | { status: Denied };

/** By name. Deleted ones are missing. */
export async function listAgents(headers: Headers): Promise<ListAgentsResult> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  return withActingAccount(who.actor, async (client) => {
    const { rows } = await client.query<AgentSummary>(
      `SELECT ${COLUMNS} FROM agent a
        WHERE a.user_id = $1 AND a.deleted_at IS NULL ORDER BY lower(a.name), a.id`,
      [who.actor.accountId],
    );
    return { status: "ok" as const, agents: rows };
  });
}

type WriteRefusal =
  Denied | "invalid_name" | "invalid_description" | "name_taken";

async function isNameTaken(
  client: PoolClient,
  accountId: string,
  name: string,
  except: string | null,
): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 FROM agent a WHERE a.user_id = $1 AND a.deleted_at IS NULL
        AND lower(a.name) = lower($2) AND a.id IS DISTINCT FROM $3::uuid`,
    [accountId, name, except],
  );
  return rows.length > 0;
}

export type CreateAgentResult =
  | { status: "created"; agent: AgentSummary }
  | { status: WriteRefusal | "limit_reached" };

/** Without a token yet, see createApiToken. */
export async function createAgent(
  headers: Headers,
  input: { name: string; description?: string },
): Promise<CreateAgentResult> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  const { accountId } = who.actor;
  const name = normalizeAgentName(input.name);
  if (name === null) return { status: "invalid_name" };
  const description = normalizeAgentDescription(input.description ?? "");
  if (description === null) return { status: "invalid_description" };
  return withActingAccount<CreateAgentResult>(who.actor, async (client) => {
    await lockAccountTokens(client, accountId);
    const { rows: count } = await client.query<{ count: string }>(
      "SELECT count(*) FROM agent WHERE user_id = $1 AND deleted_at IS NULL",
      [accountId],
    );
    if (Number(count[0]!.count) >= MAX_AGENTS) {
      return { status: "limit_reached" };
    }
    if (await isNameTaken(client, accountId, name, null)) {
      return { status: "name_taken" };
    }
    const { rows } = await client.query<AgentSummary>(
      `INSERT INTO agent AS a (user_id, name, description) VALUES ($1, $2, $3) RETURNING ${COLUMNS}`,
      [accountId, name, description],
    );
    return { status: "created", agent: rows[0]! };
  });
}

export type ChangeAgentResult =
  | { status: "changed"; agent: AgentSummary }
  | { status: WriteRefusal | "not_found" };

/**
 * What is left out stays. A new name also stands in everything that the agent did before, but not in the audit log of a
 * workspace, which keeps the name of then.
 */
export async function changeAgent(
  headers: Headers,
  agentId: string,
  input: { name?: string; description?: string },
): Promise<ChangeAgentResult> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  const { accountId } = who.actor;
  if (!UUID.test(agentId)) return { status: "not_found" };
  const name =
    input.name === undefined ? undefined : normalizeAgentName(input.name);
  if (name === null) return { status: "invalid_name" };
  const description =
    input.description === undefined
      ? undefined
      : normalizeAgentDescription(input.description);
  if (description === null) return { status: "invalid_description" };
  return withActingAccount<ChangeAgentResult>(who.actor, async (client) => {
    await lockAccountTokens(client, accountId);
    const known = await client.query(
      "SELECT 1 FROM agent WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL",
      [agentId, accountId],
    );
    if (known.rows.length === 0) return { status: "not_found" };
    if (
      name !== undefined &&
      (await isNameTaken(client, accountId, name, agentId))
    ) {
      return { status: "name_taken" };
    }
    const { rows } = await client.query<AgentSummary>(
      `UPDATE agent AS a SET name = COALESCE($3, a.name), description = COALESCE($4, a.description)
        WHERE a.id = $1 AND a.user_id = $2 AND a.deleted_at IS NULL RETURNING ${COLUMNS}`,
      [agentId, accountId, name ?? null, description ?? null],
    );
    return rows[0]
      ? { status: "changed", agent: rows[0] }
      : { status: "not_found" };
  });
}

export type DeleteAgentResult = { status: "deleted" | "not_found" | Denied };

/** Revokes its tokens, they stop working with the next request. What it did goes on naming it. */
export async function deleteAgent(
  headers: Headers,
  agentId: string,
): Promise<DeleteAgentResult> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  const { accountId } = who.actor;
  if (!UUID.test(agentId)) return { status: "not_found" };
  return withActingAccount<DeleteAgentResult>(who.actor, async (client) => {
    // No token can come to it meanwhile.
    await lockAccountTokens(client, accountId);
    // First: the database refuses to delete an agent with a valid token.
    await client.query(
      `UPDATE api_token SET revoked_at = now()
        WHERE agent_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [agentId, accountId],
    );
    const { rowCount } = await client.query(
      `UPDATE agent SET deleted_at = now()
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [agentId, accountId],
    );
    return { status: rowCount === 1 ? "deleted" : "not_found" };
  });
}
