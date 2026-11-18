import type { Actor } from "@/lib/auth/actor";
import {
  Pool,
  type PoolClient,
  type QueryResult,
  type QueryResultRow,
} from "pg";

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
  pool ??= new Pool({ ...readDbConfig(), max: 10 });
  return pool;
}

export function query<R extends QueryResultRow = QueryResultRow>(
  text: string,
  values?: unknown[],
): Promise<QueryResult<R>> {
  return getPool().query<R>(text, values);
}

/** Runs fn in one transaction on one connection; rolls back when fn throws. */
export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Transaction setting that the row level security policies read (see V5__workspaces.sql). */
export const ACTING_ACCOUNT_SETTING = "buketz.acting_account";

/**
 * Runs fn in one transaction for the acting account of the actor. Domain tables are only reached
 * through this: the account is set transaction-locally, so it cannot leak to the next user of a
 * pooled connection, and without it the policies show and allow nothing.
 */
export function withActingAccount<T>(
  actor: Actor,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (!UUID.test(actor.accountId)) throw new Error("Invalid acting account id");
  if (actor.tokenId !== undefined && !UUID.test(actor.tokenId)) {
    throw new Error("Invalid acting token id");
  }
  return withTransaction(async (client) => {
    await client.query("SELECT set_config($1, $2, true)", [
      ACTING_ACCOUNT_SETTING,
      actor.accountId,
    ]);
    return fn(client);
  });
}

export async function closePool(): Promise<void> {
  const current = pool;
  pool = undefined;
  await current?.end();
}
