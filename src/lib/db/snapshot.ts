import { Pool, type PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { actingStatements } from "./acting";
import { readDbConfig } from "./index";
import { sharedTransaction, type SharedTransaction } from "./shared";

/**
 * One state of the database for long reads, such as an export. A snapshot has a connection of its
 * own, outside the pools of the app, because its reader may be slow.
 */

/** Per process. A few more than may be open, so that a refusal does not have to wait. */
export const SNAPSHOT_CONNECTIONS = 4;
/** The caller has to close an idle snapshot earlier. This is for a process that hangs. */
const IDLE_MS = 120_000;
const STATEMENT_MS = 60_000;
const CONNECT_MS = 5_000;
const ROLLBACK_MS = 2_000;

// Each connection is closed after its snapshot. The pool only counts them.
let pool: Pool | undefined;

export type Snapshot = {
  /**
   * Everything that fn does through withActingAccount and query for the actor reads this state. The
   * operations in it must run one after the other and cannot write. An async generator belongs to
   * whoever calls its next(), so each of these calls goes through run.
   */
  run: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Frees the connection and its places, also under a running query, which then fails. */
  close: () => Promise<void>;
};

/** At most so many snapshots with this key are open at a time, over all processes. */
export type SnapshotLimit = { key: string; places: number };

/**
 * Opens a read-only snapshot for the actor, or names the limit that has no place left, null when it
 * is this process that takes no more of them. The places are locks of its transaction, so they are
 * free as soon as the connection is gone, whatever became of the process.
 */
export async function openSnapshot(
  actor: Actor,
  limits: SnapshotLimit[],
): Promise<
  | { status: "open"; snapshot: Snapshot }
  | { status: "busy"; key: string | null }
> {
  const statements = actingStatements(actor);
  pool ??= new Pool({
    ...readDbConfig(),
    max: SNAPSHOT_CONNECTIONS,
    connectionTimeoutMillis: CONNECT_MS,
    options: `-c jit=off -c statement_timeout=${STATEMENT_MS} -c idle_in_transaction_session_timeout=${IDLE_MS} -c client_connection_check_interval=5000`,
  });
  if (pool.totalCount >= SNAPSHOT_CONNECTIONS) {
    return { status: "busy", key: null };
  }
  const client = await pool.connect();
  // The next query tells. Without a listener a lost connection would end the process.
  client.on("error", () => {});
  const snapshot = snapshotOn(client, actor);
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    for (const { text, values } of statements) await client.query(text, values);
    for (const limit of limits) {
      if (!(await takePlace(client, limit))) {
        await snapshot.close();
        return { status: "busy", key: limit.key };
      }
    }
    return { status: "open", snapshot };
  } catch (error) {
    await snapshot.close();
    throw error;
  }
}

async function takePlace(
  client: PoolClient,
  { key, places }: SnapshotLimit,
): Promise<boolean> {
  for (let place = 0; place < places; place++) {
    const { rows } = await client.query<{ taken: boolean }>(
      "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS taken",
      [`snapshot:${key}:${place}`],
    );
    if (rows[0]!.taken) return true;
  }
  return false;
}

function snapshotOn(client: PoolClient, actor: Actor): Snapshot {
  // Stays open for good: work that outlives the snapshot has to fail on the closed connection
  // instead of reading another state from the pool.
  const shared: SharedTransaction = { actor, client, open: true, atEnd: [] };
  let running = 0;
  let closed: Promise<void> | undefined;
  const close = async () => {
    if (running === 0) {
      // Whoever asks again right after this finds the places free.
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        client.query("ROLLBACK").catch(() => {}),
        new Promise((resolve) => {
          timer = setTimeout(resolve, ROLLBACK_MS);
        }),
      ]);
      clearTimeout(timer);
    }
    client.release(true);
  };
  return {
    run: async (fn) => {
      if (closed) throw new Error("The snapshot is closed");
      running += 1;
      try {
        return await sharedTransaction.run(shared, fn);
      } finally {
        running -= 1;
      }
    },
    close: () => (closed ??= close()),
  };
}

/** Runs fn as if there were no snapshot around it: it reads the database as it is now. */
export function outsideSnapshot<T>(fn: () => Promise<T>): Promise<T> {
  return sharedTransaction.run(undefined, fn);
}
