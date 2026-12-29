import type { PoolClient } from "pg";
import { checkInstanceAdmin, type InstanceAdminCheck } from "@/lib/auth/access";
import { addressCounterKeys } from "@/lib/auth/attempts";
import { accountActor, type Actor } from "@/lib/auth/actor";
import {
  sendPasswordResetByAdmin,
  unusablePasswordHash,
} from "@/lib/auth/server";
import { muteBaseHistory } from "@/lib/bases/operation";
import { withActingAccount } from "@/lib/db";
import { hasBearerCredential } from "@/lib/tokens";
import {
  EVENT_GROUPS,
  EVENT_LABELS,
  SETTING_LABELS,
  type AccountEventAction,
  type AccountEventGroup,
} from "./events";
import type { LastHolder } from "./refusal";
import { getTimeZone } from "./time-zone";

/**
 * Accounts across the whole instance. Every operation takes the request headers and is for an
 * instance admin with a confirmed second factor, in person: a Bearer header is rejected even when
 * a cookie comes along. The functions in the database that do the work check the same once more.
 */

export type Denied =
  Exclude<InstanceAdminCheck, { ok: true }>["reason"] | "token_not_allowed";

export type AccountStatus = "active" | "locked" | "deleted";

export type AccountSummary = {
  id: string;
  name: string;
  /** Null for a deleted account. */
  email: string | null;
  status: AccountStatus;
  instanceAdmin: boolean;
  secondFactor: boolean;
  workspaces: { id: string; name: string }[];
  lastSignInAt: Date | null;
  createdAt: Date;
};

/** Sort key of the last entry of a page: lower-cased name, then id. */
export type AccountPageCursor = { name: string; id: string };

export type { AccountEventAction, AccountEventGroup } from "./events";

/** Of a change. A setting that may hold a secret tells only what happened to it. */
export type AccountEventDetails =
  | { secret: true; change: "set" | "changed" | "removed" }
  /** before is null when nothing is known of it. */
  | { secret: false; before: unknown; after: unknown };

export type AccountEvent = {
  id: string;
  createdAt: Date;
  action: AccountEventAction;
  /** Null for what the worker does: a workspace deleted for good and another version. */
  actor: { id: string; name: string } | null;
  /**
   * The account, or the first owner of a new workspace. For an invitation without account id is
   * null, and name too once the invitation is gone.
   */
  target: { id: string | null; name: string | null } | null;
  /** The name is null once it is deleted for good. */
  workspace: { id: string; name: string | null } | null;
  /** Key of the changed setting. */
  setting: string | null;
  /** Of a changed setting and another version. */
  details: AccountEventDetails | null;
};

const MAX_PAGE_SIZE = 100;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Deadlock and serialization failure: the transaction did nothing and may run again. */
const RETRYABLE = new Set(["40P01", "40001"]);
const MAX_ATTEMPTS = 5;

async function administrator(
  headers: Headers,
): Promise<{ ok: true; actor: Actor } | { ok: false; reason: Denied }> {
  if (hasBearerCredential(headers)) {
    return { ok: false, reason: "token_not_allowed" };
  }
  const check = await checkInstanceAdmin(headers);
  return check.ok
    ? { ok: true, actor: accountActor(check.session.user.id) }
    : check;
}

/** Cuts the extra row that tells whether another page follows. */
function pageOf<T>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  return { items, last: rows.length > limit ? items.at(-1) : undefined };
}
const pageSize = (limit: number) =>
  Math.min(Math.max(Math.trunc(limit), 1), MAX_PAGE_SIZE);

/**
 * One page of the accounts by name. search finds part of a name, an address or the name of a
 * workspace of the account. Without a status it lists active and locked accounts, deleted ones only
 * when asked for. guests keeps those that are a guest in every workspace they belong to.
 */
export async function listAccounts(
  headers: Headers,
  input: {
    search?: string;
    status?: AccountStatus;
    guests?: boolean;
    limit: number;
    after: AccountPageCursor | null;
  },
): Promise<
  | { status: "ok"; items: AccountSummary[]; next: AccountPageCursor | null }
  | { status: Denied }
> {
  const admin = await administrator(headers);
  if (!admin.ok) return { status: admin.reason };
  const limit = pageSize(input.limit);
  return withActingAccount(admin.actor, async (client) => {
    const result = await client.query<AccountSummary & { sortName: string }>(
      `SELECT * FROM (
         SELECT u.id, u.name, lower(u.name) AS "sortName",
                CASE WHEN u.deleted_at IS NULL THEN u.email END AS email,
                CASE WHEN u.deleted_at IS NOT NULL THEN 'deleted'
                     WHEN u.locked_at IS NOT NULL THEN 'locked' ELSE 'active' END AS status,
                EXISTS (SELECT 1 FROM instance_admin a WHERE a.user_id = u.id) AS "instanceAdmin",
                COALESCE(u.two_factor_enabled, false) AS "secondFactor",
                (SELECT COALESCE(json_agg(json_build_object('id', w.id, 'name', w.name)
                                          ORDER BY lower(w.name), w.id), '[]')
                   FROM workspace w WHERE w.id = ANY (app.workspaces_of_account(u.id))) AS workspaces,
                u.last_sign_in_at AS "lastSignInAt", u.created_at AS "createdAt"
           FROM auth_user u WHERE NOT u.is_agent) a
        WHERE ($1::text IS NULL OR strpos(a."sortName", lower($1::text)) > 0
                                OR strpos(a.email, lower($1::text)) > 0
                                OR EXISTS (SELECT 1 FROM workspace w
                                            WHERE w.id = ANY (app.workspaces_of_account(a.id))
                                              AND strpos(lower(w.name), lower($1::text)) > 0))
          AND CASE WHEN $2::text IS NULL THEN a.status <> 'deleted' ELSE a.status = $2::text END
          AND ($3::text IS NULL OR (a."sortName", a.id) > ($3::text, $4::uuid))
          AND ($6::boolean IS NOT TRUE OR a.id IN (SELECT app.guest_accounts()))
        ORDER BY a."sortName", a.id
        LIMIT $5`,
      [
        input.search?.trim() || null,
        input.status ?? null,
        input.after?.name ?? null,
        input.after?.id ?? null,
        limit + 1,
        input.guests ?? false,
      ],
    );
    const { items, last } = pageOf(result.rows, limit);
    return {
      status: "ok" as const,
      items: items.map((account) => ({
        id: account.id,
        name: account.name,
        email: account.email,
        status: account.status,
        instanceAdmin: account.instanceAdmin,
        secondFactor: account.secondFactor,
        workspaces: account.workspaces,
        lastSignInAt: account.lastSignInAt,
        createdAt: account.createdAt,
      })),
      next: last ? { name: last.sortName, id: last.id } : null,
    };
  });
}

const contains = (label: string, search: string) =>
  label.toLowerCase().includes(search.toLowerCase());

/**
 * One page of the log, newest first. before is the id of the last entry of the page before, total
 * counts all pages. search finds part of a name or address of a person, of the name of a workspace
 * or of the label of an entry. action, actions and groups add up. person is the id of an account
 * that did it or that it was done to. from and to are days (YYYY-MM-DD), both included, in the time
 * zone of the acting account.
 */
export async function listAccountEvents(
  headers: Headers,
  input: {
    limit: number;
    before: string | null;
    search?: string | null;
    /** Any of them, as who did it or whom it was done to. */
    person?: string | string[] | null;
    action?: AccountEventAction | null;
    actions?: AccountEventAction[];
    groups?: AccountEventGroup[];
    from?: string | null;
    to?: string | null;
  },
): Promise<
  | {
      status: "ok";
      items: AccountEvent[];
      next: string | null;
      total: number;
      timeZone: string;
    }
  | { status: Denied }
> {
  const admin = await administrator(headers);
  if (!admin.ok) return { status: admin.reason };
  const limit = pageSize(input.limit);
  const kinds = [
    ...(input.action ? [input.action] : []),
    ...(input.actions ?? []),
    ...(input.groups ?? []).flatMap((group) => EVENT_GROUPS[group].actions),
  ];
  const search = input.search?.trim() || null;
  const labelled = (labels: Record<string, string>) =>
    search
      ? Object.keys(labels).filter((key) => contains(labels[key]!, search))
      : [];
  const people = [input.person ?? []].flat().filter((id) => UUID.test(id));
  const timeZone = await getTimeZone(admin.actor);
  // a: who did it, t: the account it was done to, i: the invitation, w: the workspace.
  const source = `FROM account_event e
    LEFT JOIN auth_user a ON a.id = e.actor_id
    LEFT JOIN invitation i ON i.id = e.invitation_id
    LEFT JOIN auth_user t ON t.id = COALESCE(e.target_id,
                                             (SELECT x.id FROM auth_user x WHERE x.email = i.email))
    LEFT JOIN workspace w ON w.id = e.workspace_id
   WHERE ($1::text[] IS NULL OR e.action = ANY ($1::text[]))
     AND ($2::date IS NULL OR e.created_at >= $2::date::timestamp AT TIME ZONE $4)
     AND ($3::date IS NULL OR e.created_at < ($3::date + 1)::timestamp AT TIME ZONE $4)
     AND ($5::uuid[] IS NULL OR e.actor_id = ANY ($5::uuid[]) OR t.id = ANY ($5::uuid[]))
     AND ($6::text IS NULL OR e.action = ANY ($7::text[]) OR e.subject = ANY ($8::text[])
          OR EXISTS (SELECT 1 FROM unnest(ARRAY[
                       a.name, CASE WHEN a.deleted_at IS NULL THEN a.email END,
                       t.name, CASE WHEN t.deleted_at IS NULL THEN t.email END,
                       i.name, i.email, w.name, e.subject]) AS found(value)
                      WHERE strpos(lower(found.value), lower($6::text)) > 0))`;
  const filters = [
    kinds.length ? kinds : null,
    input.from ?? null,
    input.to ?? null,
    timeZone,
    people.length ? people : null,
    search,
    labelled(EVENT_LABELS),
    labelled(SETTING_LABELS),
  ];
  return withActingAccount(admin.actor, async (client) => {
    const counted = await client.query<{ total: number }>(
      `SELECT count(*)::int AS total ${source}`,
      filters,
    );
    const result = await client.query<AccountEvent>(
      `SELECT e.id::text AS id, e.created_at AS "createdAt", e.action,
              CASE WHEN a.id IS NOT NULL THEN json_build_object('id', a.id, 'name', a.name) END AS actor,
              CASE WHEN t.id IS NOT NULL OR e.invitation_id IS NOT NULL
                THEN json_build_object('id', t.id, 'name', COALESCE(t.name, i.name, i.email)) END AS target,
              CASE WHEN e.workspace_id IS NOT NULL
                THEN json_build_object('id', e.workspace_id, 'name', w.name) END AS workspace,
              e.subject AS setting,
              CASE WHEN e.details IS NOT NULL
                THEN jsonb_build_object('secret', false) || e.details END AS details
         ${source}
          AND ($9::bigint IS NULL OR e.id < $9::bigint)
        ORDER BY e.id DESC
        LIMIT $10`,
      [...filters, input.before, limit + 1],
    );
    const { items, last } = pageOf(result.rows, limit);
    return {
      status: "ok" as const,
      items,
      next: last?.id ?? null,
      total: counted.rows[0]!.total,
      timeZone,
    };
  });
}

type Refused = Denied | "not_found";
/** Nobody locks or deletes the account they act with. */
type Own = "own_account";

const isOwn = (accountId: string, actor: Actor) =>
  accountId.toLowerCase() === actor.accountId;

/** Runs one of the functions of the database that act on an account, with what belongs to it. */
async function act<Result extends { status: string }>(
  headers: Headers,
  accountId: string,
  run: (client: PoolClient, actor: Actor) => Promise<Result>,
): Promise<Result | { status: Refused }> {
  const admin = await administrator(headers);
  if (!admin.ok) return { status: admin.reason };
  if (!UUID.test(accountId)) return { status: "not_found" };
  for (let attempt = 1; ; attempt++) {
    try {
      return await withActingAccount(admin.actor, async (client) => {
        // The instance knows nothing of the agents of a workspace.
        const { rows } = await client.query<{ agent: boolean }>(
          "SELECT app.is_agent_account($1) AS agent",
          [accountId],
        );
        return rows[0]!.agent
          ? { status: "not_found" as const }
          : run(client, admin.actor);
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (attempt === MAX_ATTEMPTS || !code || !RETRYABLE.has(code)) {
        throw error;
      }
    }
  }
}

async function call<Result>(
  client: PoolClient,
  sql: string,
  values: unknown[],
): Promise<Result> {
  const result = await client.query<{ result: Result }>(
    `SELECT ${sql} AS result`,
    values,
  );
  return result.rows[0]!.result;
}

export type LockAccountResult =
  | { status: "locked" | "already_locked" | Refused | Own }
  | ({ status: "last_holder" } & LastHolder);

/** Ends every session, token and claim of the account and lets it in nowhere. */
export function lockAccount(
  headers: Headers,
  accountId: string,
): Promise<LockAccountResult> {
  return act<LockAccountResult>(headers, accountId, async (client, actor) =>
    isOwn(accountId, actor)
      ? { status: "own_account" }
      : call(client, "app.lock_account($1)", [accountId]),
  );
}

export type UnlockAccountResult = {
  status: "unlocked" | "not_locked" | Refused;
};

/** The account may sign in again. Sessions, tokens and claims do not come back. */
export function unlockAccount(
  headers: Headers,
  accountId: string,
): Promise<UnlockAccountResult> {
  return act<UnlockAccountResult>(headers, accountId, (client) =>
    call(client, "app.unlock_account($1)", [accountId]),
  );
}

export type ResetPasswordResult =
  { status: "reset"; mailed: boolean } | { status: "account_locked" | Refused };

/** Everybody the log of the instance names, to filter it by. */
export async function listAccountEventPeople(
  headers: Headers,
): Promise<
  { status: "ok"; items: { id: string; name: string }[] } | { status: Denied }
> {
  const admin = await administrator(headers);
  if (!admin.ok) return { status: admin.reason };
  return withActingAccount(admin.actor, async (client) => {
    const { rows } = await client.query<{ id: string; name: string }>(
      `SELECT u.id, u.name FROM auth_user u
        WHERE EXISTS (SELECT 1 FROM account_event e WHERE e.actor_id = u.id OR e.target_id = u.id)
        ORDER BY lower(u.name), u.id`,
    );
    return { status: "ok" as const, items: rows };
  });
}

/**
 * Makes the password useless, ends every session and mails a link to set a new one. Not mailed:
 * everything else is done, and the operation may run again.
 */
export async function resetAccountPassword(
  headers: Headers,
  accountId: string,
): Promise<ResetPasswordResult> {
  const result = await act<
    { status: "reset"; email: string } | { status: "account_locked" | Refused }
  >(headers, accountId, async (client) => {
    const reset = await call<{ status: "reset" | "account_locked" | Refused }>(
      client,
      "app.reset_account_password($1, $2)",
      [accountId, await unusablePasswordHash()],
    );
    if (reset.status !== "reset") return { status: reset.status };
    const account = await client.query<{ email: string }>(
      "SELECT email FROM auth_user WHERE id = $1",
      [accountId],
    );
    return { status: "reset", email: account.rows[0]!.email };
  });
  if (result.status !== "reset") return result;
  return {
    status: "reset",
    mailed: await sendPasswordResetByAdmin(result.email),
  };
}

export type ResetSecondFactorResult = {
  status: "reset" | "no_second_factor" | Refused;
};

/** Removes the second factor with its backup codes and ends every session. */
export function resetSecondFactor(
  headers: Headers,
  accountId: string,
): Promise<ResetSecondFactorResult> {
  return act<ResetSecondFactorResult>(headers, accountId, (client) =>
    call(client, "app.reset_account_second_factor($1)", [accountId]),
  );
}

export type DeleteAccountResult =
  | { status: "deleted" | Refused | Own }
  | ({ status: "last_holder" } & LastHolder);

/**
 * Removes the person for good: every access, membership and field value, name and address. What
 * the account wrote stays under the name "Gelöschtes Konto".
 */
export function deleteAccount(
  headers: Headers,
  accountId: string,
): Promise<DeleteAccountResult> {
  return act<DeleteAccountResult>(headers, accountId, async (client, actor) => {
    if (isOwn(accountId, actor)) return { status: "own_account" };
    const account = await client.query<{ email: string }>(
      "SELECT email FROM auth_user WHERE id = $1",
      [accountId],
    );
    // It empties values in bases that whoever deletes the account may not see.
    await muteBaseHistory(client);
    const result = await call<DeleteAccountResult>(
      client,
      "app.delete_account($1)",
      [accountId],
    );
    if (result.status === "deleted") {
      await client.query("DELETE FROM rate_limit_counter WHERE key = ANY($1)", [
        addressCounterKeys(account.rows[0]!.email),
      ]);
    }
    return result;
  });
}
