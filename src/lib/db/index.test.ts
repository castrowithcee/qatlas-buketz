import { afterEach, describe, expect, it, vi } from "vitest";
import { readDbConfig } from "@/lib/db";

const base = {
  DB_HOST: "db",
  DB_NAME: "qatlas-one",
  DB_USER: "buketz_app",
  DB_PASSWORD: "secret",
};

describe("readDbConfig", () => {
  it("reads the connection values and defaults the port", () => {
    expect(readDbConfig(base)).toEqual({
      host: "db",
      port: 5432,
      database: "qatlas-one",
      user: "buketz_app",
      password: "secret",
    });
  });

  it("names the missing variable", () => {
    expect(() => readDbConfig({ ...base, DB_PASSWORD: undefined })).toThrow(
      "DB_PASSWORD",
    );
  });

  it("rejects an invalid port", () => {
    expect(() => readDbConfig({ ...base, DB_PORT: "abc" })).toThrow("DB_PORT");
  });
});

describe("withActingAccount", () => {
  const account = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";

  async function load() {
    vi.resetModules();
    const calls: [string, unknown[] | undefined][] = [];
    const release = vi.fn();
    const pools: { max: number; used: number }[] = [];
    const options: Record<string, unknown>[] = [];
    vi.doMock("pg", () => ({
      Pool: class {
        own: (typeof pools)[number];
        constructor({ max, ...rest }: { max: number }) {
          this.own = { max, used: 0 };
          options.push(rest);
          pools.push(this.own);
        }
        on() {}
        async end() {}
        async query(text: string, values?: unknown[]) {
          this.own.used += 1;
          calls.push([text, values]);
          return { rows: [] };
        }
        connect = async () => ({
          query: async (text: string, values?: unknown[]) => {
            calls.push([text, values]);
            if (text === "FAIL") throw new Error("boom");
            if (text === "FULL") {
              throw Object.assign(new Error("raised"), { code: "BZ002" });
            }
            return { rows: [] };
          },
          release,
        });
      },
    }));
    vi.stubEnv("DB_HOST", "db");
    vi.stubEnv("DB_NAME", "qatlas-one");
    vi.stubEnv("DB_USER", "buketz_app");
    vi.stubEnv("DB_PASSWORD", "secret");
    return { db: await import("@/lib/db"), calls, release, pools, options };
  }

  afterEach(() => {
    vi.doUnmock("pg");
    vi.unstubAllEnvs();
  });

  it("names the refusal of what a workspace has no room for, after the rollback", async () => {
    const { db, calls } = await load();
    const { StorageLimitError } = await import("@/lib/db/storage-limit");
    const fail = (text: string) =>
      db.withActingAccount({ accountId: account }, (client) =>
        client.query(text),
      );
    await expect(fail("FULL")).rejects.toBeInstanceOf(StorageLimitError);
    expect(calls.at(-1)).toEqual(["ROLLBACK", undefined]);
    await expect(fail("FAIL")).rejects.not.toBeInstanceOf(StorageLimitError);
  });

  it("sets the account transaction-locally before running fn", async () => {
    const { db, calls, release } = await load();
    await db.withActingAccount({ accountId: account }, (client) =>
      client.query("WORK"),
    );
    expect(calls).toEqual([
      ["BEGIN", undefined],
      ["SELECT set_config($1, $2, true)", ["buketz.acting_account", account]],
      ["WORK", undefined],
      ["COMMIT", undefined],
    ]);
    expect(release).toHaveBeenCalledOnce();
  });

  it("adds the token and its read-only check before running fn", async () => {
    const { db, calls } = await load();
    await db.withActingAccount({ accountId: account, tokenId: account }, (c) =>
      c.query("WORK"),
    );
    expect(calls.slice(1, 5)).toEqual([
      ["SELECT set_config($1, $2, true)", ["buketz.acting_account", account]],
      ["SELECT set_config($1, $2, true)", ["buketz.acting_token", account]],
      [expect.stringContaining("acting_token_is_read_only()"), []],
      ["WORK", undefined],
    ]);
  });

  it("asks for the level in the chat only when the request writes there", async () => {
    const { db, calls } = await load();
    const actor = { accountId: account, tokenId: account };
    await db.withActingAccount(actor, (c) => c.query("WORK"));
    expect(calls[3]![0]).not.toContain("acting_chat_level");
    calls.length = 0;
    await db.withActingAccount({ ...actor, writesChat: true }, (c) =>
      c.query("WORK"),
    );
    expect(calls[3]![0]).toMatch(
      /acting_token_is_read_only\(\) AND app\.acting_chat_level\(\) <> 'write'$/,
    );
  });

  it("rolls back when fn throws", async () => {
    const { db, calls } = await load();
    await expect(
      db.withActingAccount({ accountId: account }, (client) =>
        client.query("FAIL"),
      ),
    ).rejects.toThrow("boom");
    expect(calls.at(-1)).toEqual(["ROLLBACK", undefined]);
  });

  it("joins a shared transaction of the same actor and only while it is open", async () => {
    const { db, calls } = await load();
    const actor = { accountId: account };
    let late: Promise<unknown> | undefined;
    let finish = () => {};
    await db.withSharedTransaction(actor, async () => {
      await db.withActingAccount(actor, (client) => client.query("ONE"));
      await db.withActingAccount(actor, (client) => client.query("TWO"));
      expect(() =>
        db.withActingAccount({ ...actor, tokenId: account }, async () => 1),
      ).toThrow("another actor");
      late = new Promise<void>((resolve) => (finish = resolve)).then(() =>
        db.withActingAccount(actor, (client) => client.query("LATE")),
      );
    });
    const work = () => calls.map(([text]) => text.split(" ")[0]);
    expect(work()).toEqual(["BEGIN", "SELECT", "ONE", "TWO", "COMMIT"]);
    finish();
    await late;
    expect(work().slice(5)).toEqual(["BEGIN", "SELECT", "LATE", "COMMIT"]);
  });

  it("keeps the operation of a shared transaction, and refuses another one in it", async () => {
    const { db, calls } = await load();
    const actor = { accountId: account, operationId: account };
    const other = "1b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
    await db.withSharedTransaction(actor, async () => {
      await db.withActingAccount(actor, (client) => client.query("ONE"));
      await db.withActingAccount({ accountId: account }, (client) =>
        client.query("TWO"),
      );
      expect(() =>
        db.withActingAccount({ ...actor, operationId: other }, async () => 1),
      ).toThrow("another operation");
    });
    await db.withSharedTransaction({ accountId: account }, async () => {
      expect(() => db.withActingAccount(actor, async () => 1)).toThrow(
        "another operation",
      );
    });
    const named = calls.filter(([text]) => text.includes("buketz.operation"));
    expect(named).toEqual([[expect.any(String), [account, "edit"]]]);
  });

  it("keeps work for the end of a shared transaction, otherwise runs it at once", async () => {
    const { db, calls } = await load();
    const actor = { accountId: account };
    const operation = (name: string) =>
      db.withActingAccount(actor, async (client) => {
        await db.runAtEnd(client, async () => {
          await client.query(`END-${name}`);
        });
        await client.query(name);
      });
    const work = () => calls.splice(0).map(([text]) => text.split(" ")[0]);
    await operation("ONE");
    expect(work()).toEqual(["BEGIN", "SELECT", "END-ONE", "ONE", "COMMIT"]);
    await db.withSharedTransaction(actor, async () => {
      await operation("ONE");
      await operation("TWO");
    });
    expect(work()).toEqual([
      "BEGIN",
      "SELECT",
      "ONE",
      "TWO",
      "END-ONE",
      "END-TWO",
      "COMMIT",
    ]);
    // One inside another does not end before it.
    await db.withSharedTransaction(actor, async () => {
      await db.withSharedTransaction(actor, () => operation("ONE"));
      await operation("TWO");
    });
    expect(work()).toEqual([
      "BEGIN",
      "SELECT",
      "ONE",
      "TWO",
      "END-ONE",
      "END-TWO",
      "COMMIT",
    ]);
  });

  it("rolls the joined work back with the shared transaction", async () => {
    const { db, calls } = await load();
    const actor = { accountId: account };
    await expect(
      db.withSharedTransaction(actor, async () => {
        await db.withActingAccount(actor, (client) => client.query("ONE"));
        throw new Error("later");
      }),
    ).rejects.toThrow("later");
    expect(calls.map(([text]) => text)).not.toContain("COMMIT");
    expect(calls.at(-1)).toEqual(["ROLLBACK", undefined]);
  });

  it("runs a statement inside a shared transaction on its connection", async () => {
    const { db, calls, pools } = await load();
    await db.withSharedTransaction({ accountId: account }, () =>
      db.query("INSIDE"),
    );
    expect(calls.map(([text]) => text.split(" ")[0])).toEqual([
      "BEGIN",
      "SELECT",
      "INSIDE",
      "COMMIT",
    ]);
    expect(pools).toEqual([{ max: 10, used: 0 }]);
    await db.query("OUTSIDE");
    expect(pools).toEqual([{ max: 10, used: 1 }]);
  });

  it("reads how many connections API clients get", async () => {
    const { db } = await load();
    const read = (value?: string) =>
      db.readApiConnections({ QONE_API_DB_CONNECTIONS: value });
    expect([read(), read(""), read("40")]).toEqual([5, 5, 40]);
    for (const value of ["0", "-1", "2.5", "many"]) {
      expect(() => read(value), value).toThrow("QONE_API_DB_CONNECTIONS");
    }
  });

  it("gives API clients fewer connections of their own", async () => {
    const { db, pools } = await load();
    await db.query("APP");
    await db.withApiPool(async () => {
      await db.query("API");
      await db.withActingAccount({ accountId: account }, () =>
        Promise.resolve(),
      );
      // For libraries that keep the pool.
      expect(db.getPool()).toBeDefined();
    });
    await db.query("APP");
    expect(pools).toEqual([
      { max: 10, used: 2 },
      { max: 5, used: 1 },
    ]);
  });

  it("gives readers without an account a few of their own, once per process", async () => {
    const { db, pools, options } = await load();
    await db.withPublicPool(() => db.query("READ"));
    // The app has several copies of the module.
    vi.resetModules();
    const copy = await import("@/lib/db");
    await copy.withPublicPool(() => copy.query("READ"));
    await copy.query("APP");
    expect(pools).toEqual([
      { max: 3, used: 2 },
      { max: 10, used: 1 },
    ]);
    expect(options[0]).toMatchObject({
      connectionTimeoutMillis: 2_000,
      options: "-c jit=off -c statement_timeout=5000",
    });
    await copy.closePool();
    await copy.withPublicPool(() => copy.query("READ"));
    expect(pools).toHaveLength(3);
    await copy.closePool();
  });

  it("rejects an id that is not a uuid before touching the database", async () => {
    const { db, calls } = await load();
    expect(() =>
      db.withActingAccount({ accountId: "x'; --" }, async () => 1),
    ).toThrow("acting account");
    expect(calls).toEqual([]);
  });

  it("names the operation that the actor takes part in", async () => {
    const { db, calls } = await load();
    const operationId = "44444444-4444-4444-8444-444444444444";
    await db.withActingAccount({ accountId: account, operationId }, () =>
      Promise.resolve(),
    );
    expect(calls.map(([, values]) => values)).toEqual([
      undefined,
      ["buketz.acting_account", account],
      [operationId, "edit"],
      undefined,
    ]);
    expect(calls[2]![0]).toContain("'buketz.operation'");
    expect(() =>
      db.withActingAccount(
        { accountId: account, operationId: "x" },
        async () => 1,
      ),
    ).toThrow("operation");
  });

  it("rejects a token id that is not a uuid", async () => {
    const { db, calls } = await load();
    expect(() =>
      db.withActingAccount(
        { accountId: account, tokenId: "nope" },
        async () => 1,
      ),
    ).toThrow("acting token");
    expect(calls).toEqual([]);
  });
});
