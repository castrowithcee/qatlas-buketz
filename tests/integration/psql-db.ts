import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import type { Socket } from "node:net";
import type { Actor } from "@/lib/auth/actor";
import { actingStatements } from "@/lib/db/acting";
import { namedStorageLimit } from "@/lib/db/storage-limit";
import { psqlConnection, RESET_SESSION } from "./stack";

// Stand-in for src/lib/db in operation-level tests: the stack publishes no database port, so the
// domain operations run their queries through a psql session of buketz_app for each transaction.
// Row level security, triggers and the role are the real ones. Only what the operations use is
// supported: what gives rows returns them, other statements only their number.

function literal(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value instanceof Date) return literal(value.toISOString());
  if (value instanceof Uint8Array) {
    return `'\\x${Buffer.from(value).toString("hex")}'::bytea`;
  }
  if (Array.isArray(value)) {
    // Without a type of its own, as the driver sends it: a function may want uuid[].
    if (value.length && value.every((it) => typeof it === "string")) {
      return literal(
        `{${value.map((it) => `"${it.replace(/[\\"]/g, "\\$&")}"`).join(",")}}`,
      );
    }
    return value.length ? `ARRAY[${value.map(literal).join(",")}]` : "'{}'";
  }
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** JSON has bytes as the text that PostgreSQL writes for them. */
const withBytes = (_key: string, value: unknown) =>
  typeof value === "string" && /^\\x(?:[0-9a-f]{2})*$/.test(value)
    ? Buffer.from(value.slice(2), "hex")
    : value;

/** Off as most tests compare the text that PostgreSQL writes. On: a time is a Date, as the driver gives it. */
export const driverDates = { on: false };
const withDates = (row: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      typeof value === "string" &&
      /^\d{4}-\d\d-\d\dT[\d:.]+[+-]\d\d:\d\d$/.test(value)
        ? new Date(value)
        : value,
    ]),
  );

/** Sessions between two transactions. Starting a process in the container takes longer than most transactions. */
const idle: Session[] = [];
const openSession = () => idle.pop() ?? new Session();

class Session {
  private proc: ChildProcess = psqlConnection();
  private buffer = "";
  private waiting: (() => void) | undefined;
  private isClosed = false;

  constructor() {
    this.proc.once("close", () => {
      this.isClosed = true;
      this.waiting?.();
    });
    // One that waits for the next transaction does not hold up the end of the test file.
    this.proc.unref();
    (this.proc.stdin as Socket).unref();
    (this.proc.stdout as Socket).unref();
    this.proc.stdout!.setEncoding("utf8");
    this.proc.stdout!.on("data", (chunk: string) => {
      this.buffer += chunk;
      this.waiting?.();
    });
  }

  /** Sends statements and returns the output up to the sentinel. */
  private async ask(sql: string): Promise<string> {
    const sentinel = `@@${randomUUID()}@@`;
    this.proc.stdin!.write(`${sql}\n\\echo ${sentinel}\n`);
    for (;;) {
      const at = this.buffer.indexOf(sentinel);
      if (at >= 0) {
        const out = this.buffer.slice(0, at);
        this.buffer = this.buffer.slice(at + sentinel.length);
        return out;
      }
      if (this.isClosed) throw new Error("The session of psql has ended");
      await new Promise<void>((resolve) => {
        this.waiting = resolve;
      });
    }
  }

  /** Sends statements and returns their output; throws on a psql error. */
  async run(sql: string): Promise<string> {
    const out = await this.ask(sql);
    if (/^ERROR:/m.test(out)) {
      // The SQLSTATE and the constraint that operations ask for, as the driver reports it.
      const code = out.includes("violates unique constraint")
        ? "23505"
        : out.includes("could not serialize")
          ? "40001"
          : out.includes("deadlock detected")
            ? "40P01"
            : out.includes("due to lock timeout")
              ? "55P03"
              : out.includes("the workspace takes no more contents")
                ? "BZ002"
                : undefined;
      const [, constraint] =
        /^CONSTRAINT NAME: +(\S+)/m.exec(await this.ask("\\errverbose")) ?? [];
      throw Object.assign(new Error(out.trim()), { code, constraint });
    }
    return out;
  }

  async query(text: string, values: unknown[] = []) {
    const sql = text
      .replace(/\$(\d+)/g, (_, n: string) => literal(values[Number(n) - 1]))
      .trim();
    const returns = /^(insert|update|delete)\b[\s\S]*\breturning\b/i.test(
      text.trim(),
    );
    if (returns || /^(select|with)\b/i.test(sql)) {
      const rowsOf =
        "SELECT coalesce(json_agg(row_to_json(t)), '[]'::json) FROM";
      // A statement that writes may only stand in a WITH, not in a subquery.
      const writes =
        returns || /^with\b[\s\S]*\b(insert into|delete from)\b/i.test(sql);
      const out = await this.run(
        writes ? `WITH t AS (${sql}) ${rowsOf} t;` : `${rowsOf} (${sql}) t;`,
      );
      const found = JSON.parse(out.trim(), withBytes) as Record<
        string,
        unknown
      >[];
      const rows = driverDates.on ? found.map(withDates) : found;
      return { rows, rowCount: rows.length };
    }
    const out = await this.run(`${sql};\n\\echo :ROW_COUNT`);
    return { rows: [], rowCount: Number(out.trim().split("\n").pop()) };
  }

  /** For the next one, which finds it like a new one. */
  async end(): Promise<void> {
    try {
      await this.ask(`${RESET_SESSION.join(";\n")};`);
      idle.push(this);
    } catch {
      // A test has ended it.
    }
  }
}

const shared = new AsyncLocalStorage<Session>();

export async function withTransaction<T>(
  fn: (client: Session) => Promise<T>,
  statements: ReturnType<typeof actingStatements> = [],
): Promise<T> {
  const session = openSession();
  try {
    await session.run("BEGIN;");
    for (const { text, values } of statements) {
      await session.query(text, values);
    }
    try {
      const result = await fn(session);
      await session.run("COMMIT;");
      return result;
    } catch (error) {
      await session.run("ROLLBACK;").catch(() => undefined);
      throw namedStorageLimit(error);
    }
  } finally {
    await session.end();
  }
}

export async function withActingAccount<T>(
  actor: Actor,
  fn: (client: Session) => Promise<T>,
): Promise<T> {
  const session = shared.getStore();
  return session ? fn(session) : withTransaction(fn, actingStatements(actor));
}

export const withSharedTransaction = <T>(
  actor: Actor,
  fn: (client: Session) => Promise<T>,
): Promise<T> =>
  withActingAccount(actor, (session) => shared.run(session, () => fn(session)));

/** Without an account and in a transaction of its own. */
export async function query(text: string, values?: unknown[]) {
  const session = openSession();
  try {
    return await session.query(text, values);
  } finally {
    await session.end();
  }
}

export const queryInTime = query;

/** Every transaction has a connection of its own here. */
export const withPublicPool = <T>(fn: () => T): T => fn();
export const withApiPool = withPublicPool;

/** Now, also in a shared transaction. */
export const runAtEnd = (_client: unknown, work: () => Promise<void>) => work();

/**
 * For Better Auth, which writes its statements itself. Needs driverDates. Only the values that the driver turns into
 * text, and what the driver tells of a statement, are of its own here.
 */
export const getPool = () => ({
  connect: async () => {
    const session = openSession();
    return {
      query: async (text: string, values: readonly unknown[] = []) => {
        const sent = values.map((value) =>
          value instanceof Date
            ? value.toISOString()
            : value && typeof value === "object" && !Array.isArray(value)
              ? JSON.stringify(value)
              : value,
        );
        const command = /^\s*(\w+)/.exec(text)![1]!.toUpperCase();
        return { ...(await session.query(text, sent)), command };
      },
      release: () => session.end(),
    };
  },
});
