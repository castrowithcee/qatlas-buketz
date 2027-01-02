import { readTimeZone } from "@/lib/accounts/time-zone";
import { getSessionFor, type Session } from "@/lib/auth/access";
import { accountActor, type Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import type { PlaceKind, TeamPlaceKind } from "@/lib/permissions";
import {
  NO_TOKEN_LIMITS,
  tokenLimitsSchema,
  type TokenLimits,
} from "@/lib/rate-limit/values";
import type { PoolClient } from "pg";
import { DEFAULT_TOKEN_EXPIRY, tokenEnd, type TokenExpiry } from "./expiry";
import { gainKey, gainsOf, type TokenGain, type TokenRights } from "./gains";
import {
  resolveAccess,
  type AccessInput,
  type ChatLevel,
  type TokenAccess,
  type TokenLevels,
  type TokenRightsHeld,
} from "./levels";
import { normalizeTokenName } from "./name";
import {
  resolveScope,
  type ScopeOption,
  type ScopeRefusal,
  type StoredScope,
} from "./scope";
import { createApiTokenValue, hashApiToken, isApiTokenFormat } from "./token";

/**
 * API tokens of an account, each of one of its agents (src/lib/agents). Those of the agents of a workspace are in
 * src/lib/agents/workspace-tokens.ts. The connection of an assistant is one without a
 * value, see src/lib/assistants, and left out by what is for tokens here. Creating, listing, changing and
 * revoking them is account management: only a signed-in human may do it, never a token, so an agent
 * cannot widen its own access. Every operation here takes the request headers and accepts a session
 * cookie only. A Bearer header is rejected even when a cookie comes along.
 */

export type { TokenExpiry } from "./expiry";
export type { TokenGain } from "./gains";
export type { ChatLevel, TokenLevels, TokenRightsHeld } from "./levels";
export type { ScopeOption } from "./scope";

/** Valid tokens per account; a bound against runaway creation, not a security limit. */
export const MAX_ACTIVE_TOKENS = 50;
/** last_used_at is refreshed at most this often, so that a busy client does not write per call. */
const LAST_USED_GRANULARITY_SECONDS = 60;

/**
 * What a token is restricted to. The names are null for what the account no longer reaches; the
 * restriction still holds then.
 */
export type TokenScope = {
  workspaces: { id: string; name: string | null }[];
  /** With every place the account no longer reaches, whatever its kind was. */
  projects: ScopedPlace[];
  teamspaces: ScopedPlace[];
  bases: ScopedPlace[];
  /** Personal areas, the own one or those the account is invited to. */
  personal: ScopedPlace[];
};
type ScopedPlace = {
  id: string;
  name: string | null;
  workspaceId: string | null;
  workspaceName: string | null;
};

export type ApiTokenSummary = {
  id: string;
  /** Tells the tokens of an agent apart. Whoever acts with it is shown by the name of the agent. */
  name: string;
  /** Of a deleted one too, then the token is revoked. */
  agent: { id: string; name: string };
  /** Without levels below manage: a token from before them, see TokenAccess. */
  readOnly: boolean;
  levels: TokenLevels;
  chat: ChatLevel;
  rights: TokenRightsHeld;
  /** Null: everything the account reaches. */
  scope: TokenScope | null;
  /** Leaves out every personal area, also one that arises later. */
  excludesPersonal: boolean;
  limits: TokenLimits;
  prefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  /** Null: without an end. A token that is over is refused until it gets another one. */
  expiresAt: Date | null;
  /** Of what changeApiToken changes. */
  version: number;
};

// Without a visible place the kind is unknown too.
const scopedPlaces = (kind: PlaceKind, condition: string, name = "p.name") => `(
      SELECT coalesce(json_agg(json_build_object('id', s.id, 'name', ${name},
                                                 'workspaceId', w.id, 'workspaceName', w.name)
                               ORDER BY lower(${name}), s.id), '[]')
        FROM unnest(t.project_ids) AS s(id)
        LEFT JOIN place pl ON pl.id = s.id
        LEFT JOIN ${kind} p ON p.id = s.id LEFT JOIN workspace w ON w.id = p.workspace_id
       WHERE ${condition})`;

const SCOPE_COLUMNS = `t.read_only AS "readOnly", t.excludes_personal AS "excludesPersonal",
  CASE WHEN t.workspace_ids IS NOT NULL THEN json_build_object(
    'workspaces', (
      SELECT coalesce(json_agg(json_build_object('id', s.id, 'name', w.name)
                               ORDER BY lower(w.name), s.id), '[]')
        FROM unnest(t.workspace_ids) AS s(id) LEFT JOIN workspace w ON w.id = s.id),
    'projects', ${scopedPlaces("project", "pl.kind IS NULL OR pl.kind = 'project'")},
    'teamspaces', ${scopedPlaces("teamspace", "pl.kind = 'teamspace'")},
    'bases', ${scopedPlaces("base", "pl.kind = 'base'")},
    'personal', ${scopedPlaces("personal", "pl.kind = 'personal'", "app.personal_name(p.id)")}
  ) END AS scope`;

export const LEVELS = `json_build_object('projects', t.projects_level, 'knowledge', t.knowledge_level,
                    'bases', t.bases_level)`;
export const RIGHTS = `json_build_object('delete', t.can_delete, 'export', t.can_export, 'import', t.can_import,
                    'automate', t.can_automate)`;

export const SUMMARY_COLUMNS = `t.id, t.label AS name, t.prefix,
  json_build_object('id', t.agent_id, 'name', t.name) AS agent, t.created_at AS "createdAt",
  t.last_used_at AS "lastUsedAt", t.revoked_at AS "revokedAt",
  t.expires_at AS "expiresAt", t.version,
  json_build_object('requests', t.request_limit, 'changes', t.change_limit,
                    'concurrent', t.concurrency_limit) AS limits,
  ${LEVELS} AS levels, t.chat_level AS chat, ${RIGHTS} AS rights, ${SCOPE_COLUMNS}`;

export type Denied = "unauthenticated" | "token_not_allowed";

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether the request presents a Bearer credential (RFC 6750 scheme, case-insensitive). */
export function hasBearerCredential(headers: Headers): boolean {
  return /^\s*bearer(\s|$)/i.test(headers.get("authorization") ?? "");
}

/** What stands behind the scheme, for headers with a Bearer credential. */
export const bearerCredential = (headers: Headers) =>
  headers.get("authorization")!.trim().slice("bearer".length).trim();

/** Who manages the agents and tokens of the account: the person in a session, never a token. */
export async function humanAccount(
  headers: Headers,
): Promise<
  { ok: true; actor: Actor; session: Session } | { ok: false; reason: Denied }
> {
  if (hasBearerCredential(headers)) {
    return { ok: false, reason: "token_not_allowed" };
  }
  const session = await getSessionFor(headers);
  if (!session) return { ok: false, reason: "unauthenticated" };
  return { ok: true, actor: accountActor(session.user.id), session };
}

/**
 * One change of the agents and tokens of the account at a time. A new password that revokes all tokens takes the same
 * lock (app.follow_password).
 */
export const lockAccountTokens = (client: PoolClient, accountId: string) =>
  client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
    `api_token:${accountId}`,
  ]);

const offeredPlaces = (kind: TeamPlaceKind, more = "") => `(
              SELECT coalesce(json_agg(json_build_object('id', p.id, 'name', p.name,
                                                         'archived', p.archived_at IS NOT NULL${more})
                                       ORDER BY (p.archived_at IS NOT NULL), lower(p.name), p.id), '[]')
                FROM ${kind} p
               WHERE p.workspace_id = w.id)`;

const PERSONAL_MARK = `, 'personal',
                (SELECT pl.area_id IS NOT NULL FROM place pl WHERE pl.id = p.id)`;

// Filters by membership: an instance admin may read every workspace row.
export async function selectScopeOptions(
  client: PoolClient,
  accountId: string,
): Promise<ScopeOption[]> {
  const result = await client.query<ScopeOption>(
    `SELECT w.id, w.name, ${offeredPlaces("project", PERSONAL_MARK)} AS projects,
            ${offeredPlaces("teamspace")} AS teamspaces,
            ${offeredPlaces("base", PERSONAL_MARK)} AS bases,
            (SELECT coalesce(json_agg(json_build_object('id', p.id, 'name', app.personal_name(p.id))
                                      ORDER BY (p.owner_id = $1) IS TRUE DESC, lower(app.personal_name(p.id)), p.id), '[]')
               FROM personal p WHERE p.workspace_id = w.id) AS personal
       FROM workspace w
      WHERE EXISTS (SELECT 1 FROM workspace_member m
                     WHERE m.workspace_id = w.id AND m.user_id = $1)
        AND NOT app.is_workspace_deleted(w.id)
      ORDER BY lower(w.name), w.id`,
    [accountId],
  );
  return result.rows;
}

export type ListScopeOptionsResult =
  { status: "ok"; workspaces: ScopeOption[] } | { status: Denied };

/** The workspaces and places the signed-in account may restrict a token to: its own. */
export async function listScopeOptions(
  headers: Headers,
): Promise<ListScopeOptionsResult> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  return withActingAccount(who.actor, async (client) => ({
    status: "ok" as const,
    workspaces: await selectScopeOptions(client, who.actor.accountId),
  }));
}

/** Whether a statement is about the connection of an assistant, given as this parameter, or about a token. */
const isConnection = (parameter: string) =>
  `(client_id IS NOT NULL) = ${parameter}`;

export type TokenInput = AccessInput & {
  /** Null leaves it as it is. */
  name: string | null;
  /**
   * Every workspace, also later ones. Without it the token is restricted to what the lists below name,
   * and they must name something. Not together with any of them.
   */
  allWorkspaces?: boolean;
  workspaceIds: string[];
  projectIds: string[];
  teamspaceIds: string[];
  baseIds: string[];
  /** Personal areas the account sees. */
  personalIds?: string[];
  /**
   * Leaves out every personal area with its projects and bases, the own one and those the account is
   * invited to. Not together with personalIds or a project or base in one.
   */
  excludesPersonal?: boolean;
  /** Tighter than those of the instance, which stay the upper bound. */
  limits?: TokenLimits;
  /** Without it a new token gets DEFAULT_TOKEN_EXPIRY, and a changed one keeps its end. */
  expiry?: TokenExpiry;
};

export type CreateApiTokenInput = TokenInput & {
  name: string;
  /** Of the account. Without one the token gets an agent of its own with its name, numbered when that is taken. */
  agentId?: string;
};

export type InputRefusal =
  /** no_access: in no area at all. invalid_expiry: no day, or one that is over. */
  | {
      status:
        "invalid_name" | "invalid_levels" | "no_access" | "invalid_expiry";
    }
  /** Names those that are wrong. */
  | { status: "invalid_limits"; limits: string[] };

export function readInput(
  input: AccessInput & Pick<TokenInput, "name" | "limits">,
):
  | {
      ok: true;
      name: string | null;
      access: TokenAccess;
      limits: TokenLimits;
    }
  | InputRefusal {
  const name = input.name === null ? null : normalizeTokenName(input.name);
  if (input.name !== null && !name) return { status: "invalid_name" };
  const access = resolveAccess(input);
  if (typeof access === "string") return { status: access };
  const limits = tokenLimitsSchema.safeParse(input.limits ?? NO_TOKEN_LIMITS);
  if (!limits.success) {
    return {
      status: "invalid_limits",
      limits: limits.error.issues.map(({ path }) => String(path[0])),
    };
  }
  return { ok: true, name, access, limits: limits.data };
}

/** In the order of ACCESS_NAMES. */
export const accessValues = ({ levels, chat, rights }: TokenAccess) => [
  levels.projects,
  levels.knowledge,
  levels.bases,
  rights.delete,
  rights.export,
  rights.import,
  rights.automate,
  chat,
];
export const ACCESS_NAMES =
  "projects_level, knowledge_level, bases_level, can_delete, can_export, can_import, can_automate, chat_level";

/** False once a new password has ended the session while this waited for lockAccountTokens. */
export async function isStillSignedIn(
  client: PoolClient,
  session: Session,
): Promise<boolean> {
  const { rows } = await client.query(
    "SELECT 1 FROM auth_session WHERE id = $1",
    [session.session.id],
  );
  return rows.length > 0;
}

/** Whether the account may have another valid token. Only under lockAccountTokens. */
export async function hasRoom(
  client: PoolClient,
  accountId: string,
): Promise<boolean> {
  const active = await client.query<{ count: string }>(
    `SELECT count(*) FROM api_token
      WHERE user_id = $1 AND app.token_is_live(revoked_at, expires_at)`,
    [accountId],
  );
  return Number(active.rows[0]!.count) < MAX_ACTIVE_TOKENS;
}

/** As tokenEnd, in the time zone of the account. */
export const readExpiry = async (
  client: PoolClient,
  accountId: string,
  expiry: TokenExpiry,
) => tokenEnd(expiry, await readTimeZone(client, accountId));

/** What the input chooses of what the account reaches, and of what the token names already. */
function chooseScope(
  options: ScopeOption[],
  input: TokenInput,
  held?: { workspaceIds: string[]; placeIds: string[] },
): StoredScope | ScopeRefusal {
  const scope = resolveScope(options, input, held);
  const choosesPersonal =
    !!input.personalIds?.length ||
    options.some(
      ({ projects, bases }) =>
        projects.some((p) => p.personal && input.projectIds.includes(p.id)) ||
        bases.some((b) => b.personal && input.baseIds.includes(b.id)),
    );
  if (typeof scope !== "string" && input.excludesPersonal && choosesPersonal) {
    return "invalid_scope";
  }
  return scope;
}

const NO_PLACES = { workspaceIds: [], placeIds: [] };

/** Whether a connection would name a workspace anew that keeps its assistant out. */
async function namesShutOut(
  client: PoolClient,
  assistant: string,
  options: ScopeOption[],
  after: StoredScope,
  before: StoredScope = NO_PLACES,
): Promise<boolean> {
  // All workspaces name none, and after that nothing is new.
  if (!after.workspaceIds || !before.workspaceIds) return false;
  const named = ({ workspaceIds, placeIds }: typeof before) =>
    options
      .filter(
        (option) =>
          workspaceIds!.includes(option.id) ||
          [
            ...option.projects,
            ...option.teamspaces,
            ...option.bases,
            ...option.personal,
          ].some(({ id }) => placeIds!.includes(id)),
      )
      .map(({ id }) => id);
  const had = named(before);
  const added = named(after).filter((id) => !had.includes(id));
  const { rowCount } = await client.query(
    `SELECT 1 FROM workspace_setting
      WHERE workspace_id = ANY ($1::uuid[]) AND $2 = ANY (blocked_assistants)`,
    [added, assistant],
  );
  return rowCount !== 0;
}

type AddRefusal =
  | InputRefusal
  | { status: Denied | ScopeRefusal | "limit_reached" | "blocked_assistant" }
  | { status: "agent_not_found" };

/**
 * Adds a token of the signed-in account, or a connection. `agentOf` runs where nobody else changes the tokens of the
 * account: null for an agent of its own, undefined refuses.
 */
export async function addToken(
  headers: Headers,
  input: TokenInput & { name: string },
  key: {
    hash: string;
    prefix: string;
    /** Both of a connection alone: its address and the key of its provider. */
    clientId: string | null;
    assistant: string | null;
    /** Of a connection that has a name beside that of its agent. Without it the name is the label. */
    label?: string;
  },
  agentOf: (
    client: PoolClient,
    accountId: string,
  ) => Promise<string | null | undefined>,
): Promise<{ status: "created"; summary: ApiTokenSummary } | AddRefusal> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  const read = readInput(input);
  if (!("ok" in read)) return read;
  const { name, access, limits } = read;
  const { accountId } = who.actor;
  return withActingAccount(who.actor, async (client) => {
    // Two parallel creations cannot both pass the limit.
    await lockAccountTokens(client, accountId);
    if (!(await isStillSignedIn(client, who.session))) {
      return { status: "unauthenticated" as const };
    }
    const agentId = await agentOf(client, accountId);
    if (agentId === undefined) return { status: "agent_not_found" as const };
    if (!(await hasRoom(client, accountId))) {
      return { status: "limit_reached" as const };
    }
    // A connection ends when nobody uses it.
    const ends =
      key.clientId === null
        ? await readExpiry(
            client,
            accountId,
            input.expiry ?? DEFAULT_TOKEN_EXPIRY,
          )
        : null;
    if (ends === undefined) return { status: "invalid_expiry" as const };
    const options = await selectScopeOptions(client, accountId);
    const scope = chooseScope(options, input);
    if (typeof scope === "string") return { status: scope };
    if (
      key.assistant &&
      (await namesShutOut(client, key.assistant, options, scope))
    ) {
      return { status: "blocked_assistant" as const };
    }
    const inserted = await client.query<ApiTokenSummary>(
      // app.give_token_agent makes the name the label and puts that of the agent in its place.
      `INSERT INTO api_token AS t
         (user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids,
          excludes_personal, request_limit, change_limit, concurrency_limit, agent_id, ${ACCESS_NAMES},
          client_id, assistant, label, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6::uuid[], $7::uuid[], $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
       RETURNING ${SUMMARY_COLUMNS}`,
      [
        accountId,
        name,
        key.hash,
        key.prefix,
        access.readOnly,
        scope.workspaceIds,
        scope.placeIds,
        input.excludesPersonal ?? false,
        limits.requests,
        limits.changes,
        limits.concurrent,
        agentId,
        ...accessValues(access),
        key.clientId,
        key.assistant,
        key.label ?? null,
        ends?.toISOString() ?? null,
      ],
    );
    return { status: "created" as const, summary: inserted.rows[0]! };
  });
}

export type CreateApiTokenResult =
  { status: "created"; token: string; summary: ApiTokenSummary } | AddRefusal;

/**
 * Creates a token for the signed-in account. The returned plain value is the only copy.
 */
export async function createApiToken(
  headers: Headers,
  input: CreateApiTokenInput,
): Promise<CreateApiTokenResult> {
  const { agentId } = input;
  const { token, hash, displayPrefix: prefix } = createApiTokenValue();
  const added = await addToken(
    headers,
    input,
    { hash, prefix, clientId: null, assistant: null },
    async (client, accountId) => {
      if (agentId === undefined) return null;
      if (!UUID.test(agentId)) return undefined;
      const { rows } = await client.query(
        "SELECT 1 FROM agent WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL",
        [agentId, accountId],
      );
      return rows.length > 0 ? agentId : undefined;
    },
  );
  return added.status === "created" ? { ...added, token } : added;
}

export type ListApiTokensResult =
  { status: "ok"; tokens: ApiTokenSummary[] } | { status: Denied };

/** The signed-in account's tokens, newest first, revoked and expired ones included. */
export async function listApiTokens(
  headers: Headers,
): Promise<ListApiTokensResult> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  return withActingAccount(who.actor, async (client) => {
    const result = await client.query<ApiTokenSummary>(
      `SELECT ${SUMMARY_COLUMNS}
         FROM api_token t
        WHERE t.user_id = $1 AND t.client_id IS NULL
        ORDER BY t.created_at DESC, t.id`,
      [who.actor.accountId],
    );
    return { status: "ok" as const, tokens: result.rows };
  });
}

export type ChangeApiTokenInput = TokenInput & {
  name: string;
} & Based;

/** What a change relies on. */
export type Based = {
  /** The one that the input is based on. */
  version: number;
  /** The gains that the person has confirmed, by gainKey. */
  confirmed?: string[];
};

export type ChangeApiTokenResult =
  | { status: "changed"; summary: ApiTokenSummary }
  /** Nothing is changed yet. All of them, also those that were confirmed. */
  | { status: "needs_confirmation"; gains: TokenGain[] }
  | InputRefusal
  | {
      status:
        | Denied
        | ScopeRefusal
        | "blocked_assistant"
        | "not_found"
        | "already_revoked"
        | "version_conflict"
        /** The token is over and would be valid again beside too many others. */
        | "limit_reached";
    };

/**
 * Replaces the name of one of the signed-in account's tokens and all that restricts it, from its next request on. It may
 * be over, but not revoked. Its value stays. Nothing is added that the account does not reach or that it has not
 * confirmed, except time. What the token names and the account no longer reaches stays when the input names it, by
 * whatever kind.
 */
export const changeApiToken = (
  headers: Headers,
  tokenId: string,
  input: ChangeApiTokenInput,
) => changeToken(headers, tokenId, input, false);

/** The same for a connection as well. */
export async function changeToken(
  headers: Headers,
  tokenId: string,
  input: TokenInput & Based,
  connection: boolean,
): Promise<ChangeApiTokenResult> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  if (!UUID.test(tokenId)) return { status: "not_found" };
  const read = readInput(input);
  if (!("ok" in read)) return read;
  const { name, access, limits } = read;
  const { accountId } = who.actor;
  return withActingAccount<ChangeApiTokenResult>(who.actor, async (client) => {
    await lockAccountTokens(client, accountId);
    if (!(await isStillSignedIn(client, who.session))) {
      return { status: "unauthenticated" };
    }
    const found = await client.query<
      TokenRights & {
        version: number;
        isLive: boolean;
        assistant: string | null;
      }
    >(
      `SELECT version, assistant, app.token_is_live(revoked_at, expires_at) AS "isLive",
              read_only AS "readOnly", ${LEVELS} AS levels, chat_level AS chat, ${RIGHTS} AS rights,
              excludes_personal AS "excludesPersonal", workspace_ids AS "workspaceIds", project_ids AS "placeIds",
              json_build_object('requests', request_limit, 'changes', change_limit,
                                'concurrent', concurrency_limit) AS limits
         FROM api_token t
        WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND ${isConnection("$3")} FOR UPDATE`,
      [tokenId, accountId, connection],
    );
    const before = found.rows[0];
    if (!before) {
      return { status: await missing(client, accountId, tokenId, connection) };
    }
    if (before.version !== input.version) return { status: "version_conflict" };
    let ends: Date | null | undefined;
    if (input.expiry !== undefined) {
      ends = await readExpiry(client, accountId, input.expiry);
      if (ends === undefined) return { status: "invalid_expiry" };
      if (!before.isLive && !(await hasRoom(client, accountId))) {
        return { status: "limit_reached" };
      }
    }
    const options = await selectScopeOptions(client, accountId);
    const scope = chooseScope(
      options,
      input,
      before.workspaceIds === null ? undefined : before,
    );
    if (typeof scope === "string") return { status: scope };
    if (
      before.assistant &&
      (await namesShutOut(client, before.assistant, options, scope, before))
    ) {
      return { status: "blocked_assistant" };
    }
    const after: TokenRights = {
      ...scope,
      ...access,
      excludesPersonal: input.excludesPersonal ?? false,
      limits,
    };
    const gains = gainsOf(options, before, after);
    if (gains.some((gain) => !input.confirmed?.includes(gainKey(gain)))) {
      return { status: "needs_confirmation", gains };
    }
    const changed = await client.query<ApiTokenSummary>(
      `UPDATE api_token AS t
          SET label = COALESCE($3, t.label), read_only = $4, workspace_ids = $5::uuid[], project_ids = $6::uuid[],
              excludes_personal = $7, request_limit = $8, change_limit = $9, concurrency_limit = $10,
              (${ACCESS_NAMES}) = ROW ($11, $12, $13, $14, $15, $16, $17, $18),
              expires_at = CASE WHEN $19 THEN $20::timestamptz ELSE t.expires_at END
        WHERE t.id = $1 AND t.user_id = $2
       RETURNING ${SUMMARY_COLUMNS}`,
      [
        tokenId,
        accountId,
        name,
        after.readOnly,
        after.workspaceIds,
        after.placeIds,
        after.excludesPersonal,
        limits.requests,
        limits.changes,
        limits.concurrent,
        ...accessValues(access),
        input.expiry !== undefined,
        ends?.toISOString() ?? null,
      ],
    );
    return { status: "changed", summary: changed.rows[0]! };
  });
}

/** Why there is no token with this id that could be changed. */
async function missing(
  client: PoolClient,
  accountId: string,
  tokenId: string,
  connection: boolean,
): Promise<"already_revoked" | "not_found"> {
  const known = await client.query(
    `SELECT 1 FROM api_token WHERE id = $1 AND user_id = $2 AND ${isConnection("$3")}`,
    [tokenId, accountId, connection],
  );
  return known.rowCount === 1 ? "already_revoked" : "not_found";
}

export type RevokeApiTokenResult = {
  status: "revoked" | "already_revoked" | "not_found" | Denied;
};

/** Revokes one of the signed-in account's tokens; it stops working with the next request. */
export const revokeApiToken = (headers: Headers, tokenId: string) =>
  revokeToken(headers, tokenId, false);

/** The same for a connection as well. */
export async function revokeToken(
  headers: Headers,
  tokenId: string,
  connection: boolean,
): Promise<RevokeApiTokenResult> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  if (!UUID.test(tokenId)) return { status: "not_found" };
  return withActingAccount(who.actor, async (client) => {
    const revoked = await client.query(
      `UPDATE api_token SET revoked_at = now()
        WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND ${isConnection("$3")}`,
      [tokenId, who.actor.accountId, connection],
    );
    if (revoked.rowCount === 1) return { status: "revoked" as const };
    return {
      status: await missing(client, who.actor.accountId, tokenId, connection),
    };
  });
}

export type ActingToken = {
  id: string;
  name: string;
  /** workspace: an agent of the workspace, which belongs to no person. */
  agent: { id: string; name: string; description: string; workspace?: true };
  readOnly: boolean;
  levels: TokenLevels;
  chat: ChatLevel;
  rights: TokenRightsHeld;
  scope: TokenScope | null;
  excludesPersonal: boolean;
  expiresAt: Date | null;
};

/** The token the actor came in with, with its agent and restriction; null for a session. */
export async function getActingToken(
  actor: Actor,
): Promise<ActingToken | null> {
  if (actor.tokenId === undefined) return null;
  return withActingAccount(actor, async (client) => {
    const result = await client.query<ActingToken>(
      `SELECT t.id, t.label AS name, ${LEVELS} AS levels, t.chat_level AS chat, ${RIGHTS} AS rights, ${SCOPE_COLUMNS},
              t.expires_at AS "expiresAt",
              json_strip_nulls(json_build_object('id', a.id, 'name', a.name, 'description', a.description,
                'workspace', CASE WHEN a.workspace_id IS NOT NULL THEN true END)) AS agent
         FROM api_token t JOIN agent a ON a.id = t.agent_id WHERE t.id = $1`,
      [actor.tokenId],
    );
    return result.rows[0] ?? null;
  });
}

/**
 * The actor behind a presented token, whether it may only read, what it may do in the chat, its rights and its own limits, or null for an
 * unknown, malformed, revoked or expired one. The lookup goes through the hash only; the plain token is never stored, logged or put in an error.
 * Revocation takes effect with the next call because nothing is cached.
 */
export async function authenticateApiToken(presented: string): Promise<{
  actor: Actor;
  readOnly: boolean;
  chat: ChatLevel;
  rights: TokenRightsHeld;
  limits: TokenLimits;
} | null> {
  if (!isApiTokenFormat(presented)) return null;
  const found = await query<{
    user_id: string;
    token_id: string;
    read_only: boolean;
    can_delete: boolean;
    can_export: boolean;
    can_import: boolean;
    can_automate: boolean;
    chat: ChatLevel;
    request_limit: number | null;
    change_limit: number | null;
    concurrency_limit: number | null;
  }>(
    `SELECT user_id, token_id, read_only, can_delete, can_export, can_import, can_automate,
            request_limit, change_limit, concurrency_limit, app.chat_level_of_token(token_id) AS chat
       FROM app.find_api_token($1)`,
    [hashApiToken(presented)],
  );
  const row = found.rows[0];
  if (!row) return null;
  await touchLastUsed(row.user_id, row.token_id);
  return {
    actor: { accountId: row.user_id, tokenId: row.token_id },
    readOnly: row.read_only,
    chat: row.chat,
    rights: {
      delete: row.can_delete,
      export: row.can_export,
      import: row.can_import,
      automate: row.can_automate,
    },
    limits: {
      requests: row.request_limit,
      changes: row.change_limit,
      concurrent: row.concurrency_limit,
    },
  };
}

/** Whether a presented token that authenticateApiToken refuses only has to be extended. */
export async function isApiTokenExpired(presented: string): Promise<boolean> {
  if (!isApiTokenFormat(presented)) return false;
  const { rows } = await query<{ expired: boolean }>(
    "SELECT app.is_api_token_expired($1) AS expired",
    [hashApiToken(presented)],
  );
  return rows[0]!.expired;
}

async function touchLastUsed(
  accountId: string,
  tokenId: string,
): Promise<void> {
  try {
    // As the account: a token changes no token, and a read-only one could not write at all.
    await withActingAccount(accountActor(accountId), (client) =>
      client.query(
        `UPDATE api_token SET last_used_at = now()
          WHERE id = $1 AND user_id = $2 AND app.token_is_live(revoked_at, expires_at)
            AND (last_used_at IS NULL
                 OR last_used_at < now() - make_interval(secs => $3))`,
        [tokenId, accountId, LAST_USED_GRANULARITY_SECONDS],
      ),
    );
  } catch {
    // Bookkeeping must not fail an otherwise valid call.
  }
}
