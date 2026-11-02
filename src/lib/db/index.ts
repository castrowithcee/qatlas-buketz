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

export async function closePool(): Promise<void> {
  const current = pool;
  pool = undefined;
  await current?.end();
}
