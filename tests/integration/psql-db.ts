import { randomUUID } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import type { Actor } from "@/lib/auth/actor";
import { psqlConnection } from "./stack";

// Stand-in for src/lib/db in operation-level tests: the stack publishes no database port, so the
// domain operations run their queries through one psql session of buketz_app per transaction.
// Row level security, triggers and the role are the real ones. Only what the operations use is
// supported: SELECT statements return rows, other statements return none.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function literal(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return `'${String(value).replace(/'/g, "''")}'`;
}

class Session {
  private proc: ChildProcess = psqlConnection();
  private buffer = "";
  private waiting: (() => void) | undefined;

  constructor() {
    this.proc.stdout!.setEncoding("utf8");
    this.proc.stdout!.on("data", (chunk: string) => {
      this.buffer += chunk;
      this.waiting?.();
    });
  }

  /** Sends statements and returns the output up to the sentinel; throws on a psql error. */
  async run(sql: string): Promise<string> {
    const sentinel = `@@${randomUUID()}@@`;
    this.proc.stdin!.write(`${sql}\n\\echo ${sentinel}\n`);
    for (;;) {
      const at = this.buffer.indexOf(sentinel);
      if (at >= 0) {
        const out = this.buffer.slice(0, at);
        this.buffer = this.buffer.slice(at + sentinel.length);
        if (/^ERROR:/m.test(out)) {
          throw new Error(out.trim());
        }
        return out;
      }
      await new Promise<void>((resolve) => {
        this.waiting = resolve;
      });
    }
  }

  async query(text: string, values: unknown[] = []) {
    const sql = text
      .replace(/\$(\d+)/g, (_, n: string) => literal(values[Number(n) - 1]))
      .trim();
    if (/^(select|with)\b/i.test(sql)) {
      const out = await this.run(
        `SELECT coalesce(json_agg(row_to_json(t)), '[]'::json) FROM (${sql}) t;`,
      );
      const rows = JSON.parse(out.trim()) as unknown[];
      return { rows, rowCount: rows.length };
    }
    await this.run(`${sql};`);
    return { rows: [], rowCount: 0 };
  }

  end(): void {
    this.proc.stdin!.end();
  }
}

export async function withActingAccount<T>(
  actor: Actor,
  fn: (client: Session) => Promise<T>,
): Promise<T> {
  if (!UUID.test(actor.accountId)) throw new Error("Invalid acting account id");
  const session = new Session();
  try {
    await session.run("BEGIN;");
    await session.run(
      `SELECT set_config('buketz.acting_account', ${literal(actor.accountId)}, true);`,
    );
    try {
      const result = await fn(session);
      await session.run("COMMIT;");
      return result;
    } catch (error) {
      await session.run("ROLLBACK;").catch(() => undefined);
      throw error;
    }
  } finally {
    session.end();
  }
}
