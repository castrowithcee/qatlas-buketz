import { AsyncLocalStorage } from "node:async_hooks";
import type { Actor } from "@/lib/auth/actor";
import {
  Pool,
  type PoolClient,
  type QueryResult,
  type QueryResultRow,
} from "pg";
import { actingStatements } from "./acting";
import { sharedTransaction, type SharedTransaction } from "./shared";
import { namedStorageLimit } from "./storage-limit";

/**
 * The only module allowed to talk to the database. It connects with the runtime role
 * (no SUPERUSER, no BYPASSRLS); the migration owner role is never used here.
 */

export type DbConfig = {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
};

export function readDbConfig(
  env: Record<string, string | undefined> = process.env,
): DbConfig {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`Environment variable ${name} is missing`);
    return value;
  };
  const port = Number(env.DB_PORT ?? "5432");
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error("Environment variable DB_PORT is not a valid port");
  }
  return {
    host: required("DB_HOST"),
    port,
    database: required("DB_NAME"),
    user: required("DB_USER"),
    password: required("DB_PASSWORD"),
  };
}

// Created on first use so that building the app does not need a database.
let pool: Pool | undefined;

/** The shared pool. Only for libraries that need a pg Pool themselves (Better Auth). */
export function getPool(): Pool {
  pool ??= new Pool({
    ...readDbConfig(),
    max: 10,
    // The policies make the planner expect far more work than there is, and compiling a query for it
    // takes longer than running it.
    options: "-c jit=off",
  });
  return pool;
}

/**
 * Half of what the shared pool has, so that the load of API clients leaves the app its connections
 * and most of the database. Every process of the app adds it to the connections the database allows
 * (100 by default): two of them, the worker and collab stay below 60, with those of snapshot.ts and
 * for people without an account, which collab has too, below 84. An operator may raise it, and then
 * has to raise what the database allows as well.
 */
const API_CONNECTIONS = 5;

/** Per process of the app, QONE_API_DB_CONNECTIONS. */
export function readApiConnections(
  env: Record<string, string | undefined> = process.env,
): number {
  // Empty counts as unset: compose passes unset variables as empty strings.
  const connections = Number(env.QONE_API_DB_CONNECTIONS || API_CONNECTIONS);
  if (!Number.isInteger(connections) || connections <= 0) {
    throw new Error(
      "Environment variable QONE_API_DB_CONNECTIONS must be a whole number from 1",
    );
  }
  return connections;
}
let apiPool: Pool | undefined;
const chosenPool = new AsyncLocalStorage<() => Pool>();

function getApiPool(): Pool {
  if (!apiPool) {
    apiPool = new Pool({
      ...readDbConfig(),
      max: readApiConnections(),
      options: "-c jit=off",
    });
    // The next query tells. Without a listener a lost connection would end the process.
    apiPool.on("error", () => {});
  }
  return apiPool;
}

/** Everything fn does with the database runs on the connections for API clients. */
export function withApiPool<T>(fn: () => T): T {
  return chosenPool.run(getApiPool, fn);
}

/** Per process, see API_CONNECTIONS. Also for HTML files on the second domain, see src/preview/. */
const PUBLIC_CONNECTIONS = 3;
const PUBLIC_WAIT_MS = 2_000;
const PUBLIC_STATEMENT_MS = 5_000;
// The proxy, the pages and the route handlers each have a copy of this module.
const perProcess = globalThis as { qatlasOnePublicPool?: Pool };

function getPublicPool(): Pool {
  if (!perProcess.qatlasOnePublicPool) {
    perProcess.qatlasOnePublicPool = new Pool({
      ...readDbConfig(),
      max: PUBLIC_CONNECTIONS,
      connectionTimeoutMillis: PUBLIC_WAIT_MS,
      options: `-c jit=off -c statement_timeout=${PUBLIC_STATEMENT_MS}`,
    });
    // As above.
    perProcess.qatlasOnePublicPool.on("error", () => {});
  }
  return perProcess.qatlasOnePublicPool;
}

/**
 * Everything fn does with the database runs on the connections for requests without a session. It
 * fails when none gets free in time, so that they never hold up anybody else.
 */
export function withPublicPool<T>(fn: () => T): T {
  return chosenPool.run(getPublicPool, fn);
}

const currentPool = (): Pool => (chosenPool.getStore() ?? getPool)();

/**
 * One statement on a connection of its own. Inside a shared transaction it takes part in that:
 * waiting for a second connection while holding one would block the pool for good once enough
 * requests do it at the same time.
 */
export function query<R extends QueryResultRow = QueryResultRow>(
  text: string,
  values?: unknown[],
): Promise<QueryResult<R>> {
  const shared = sharedTransaction.getStore();
  return shared?.open
    ? shared.client.query<R>(text, values)
    : currentPool().query<R>(text, values);
}

const ANSWER_MS = 5_000;
let timedPool: Pool | undefined;

/**
 * Like query, but fails when the connection or the answer takes longer than five seconds. It has a
 * connection of its own, so it neither waits for the pool nor takes a place there.
 */
export function queryInTime<R extends QueryResultRow = QueryResultRow>(
  text: string,
  values?: unknown[],
): Promise<QueryResult<R>> {
  if (!timedPool) {
    timedPool = new Pool({
      ...readDbConfig(),
      max: 1,
      options: "-c jit=off",
      connectionTimeoutMillis: ANSWER_MS,
      query_timeout: ANSWER_MS,
    });
    // The next query tells. Without a listener a lost connection would end the process.
    timedPool.on("error", () => {});
  }
  return timedPool.query<R>(text, values);
}

/** Runs fn in one transaction on one connection; rolls back when fn throws. */
export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await currentPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw namedStorageLimit(error);
  } finally {
    client.release();
  }
}

/**
 * Like withActingAccount, but every withActingAccount of the same actor inside fn joins this
 * transaction instead of opening its own. This is how a caller commits whole domain operations
 * together with something of its own. The operations in fn must run one after the other. What goes
 * through withActingAccount and query() takes part, withTransaction() does not. Its operation is that of
 * this actor, and one that names another is refused.
 */
export function withSharedTransaction<T>(
  actor: Actor,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return withActingAccount(actor, async (client) => {
    // Inside another one its work for the end waits for the end of that, since more may follow there.
    if (sharedTransaction.getStore()?.open) return fn(client);
    const shared: SharedTransaction = {
      actor,
      client,
      open: true,
      atEnd: [],
    };
    try {
      const result = await sharedTransaction.run(shared, () => fn(client));
      for (const work of shared.atEnd) await work();
      return result;
    } finally {
      shared.open = false;
    }
  });
}

/**
 * Runs work of a transaction at its end, before the commit: at once, or after everything else when
 * other operations may still follow in a shared transaction. For what takes a lock that nobody may
 * hold while waiting for another one.
 */
export async function runAtEnd(
  client: unknown,
  work: () => Promise<void>,
): Promise<void> {
  const shared = sharedTransaction.getStore();
  if (shared?.open && shared.client === client) shared.atEnd.push(work);
  else await work();
}

/**
 * Runs fn in one transaction for the actor. Domain tables are only reached through this: account
 * and token are set transaction-locally, so they cannot leak to the next user of a pooled
 * connection, and without an account the policies show and allow nothing.
 */
export function withActingAccount<T>(
  actor: Actor,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const statements = actingStatements(actor);
  const shared = sharedTransaction.getStore();
  // Work that outlives the shared transaction must not touch its released connection.
  if (shared?.open) {
    if (
      shared.actor.accountId !== actor.accountId ||
      shared.actor.tokenId !== actor.tokenId
    ) {
      throw new Error("The shared transaction belongs to another actor");
    }
    // It has its name since its beginning.
    if (
      actor.operationId !== undefined &&
      shared.actor.operationId !== actor.operationId
    ) {
      throw new Error("The shared transaction belongs to another operation");
    }
    return fn(shared.client);
  }
  return withTransaction(async (client) => {
    for (const { text, values } of statements) await client.query(text, values);
    return fn(client);
  });
}

export async function closePool(): Promise<void> {
  const current = [pool, apiPool, timedPool, perProcess.qatlasOnePublicPool];
  pool = undefined;
  perProcess.qatlasOnePublicPool = undefined;
  apiPool = undefined;
  timedPool = undefined;
  await Promise.all(current.map((it) => it?.end()));
}
