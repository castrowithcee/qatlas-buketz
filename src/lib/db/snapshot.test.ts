import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ACTOR = { accountId: "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10" };
const OWN = { key: "own", places: 1 };
const ALL = { key: "all", places: 2 };

/** Locks held by anybody, and what each connection was asked. */
let locks: Set<string>;
let snapshots: string[][];
let pooled: string[];
/** Resolved when a query called HANG may answer, rejected when its connection is closed. */
let hanging: ((error: Error) => void) | undefined;

class FakePool {
  clients = new Set<object>();
  constructor(readonly config: { max: number }) {}
  on() {}
  get totalCount() {
    return this.clients.size;
  }
  async query(text: string) {
    pooled.push(text);
    return { rows: [] };
  }
  async connect() {
    const calls: string[] = [];
    const own: string[] = [];
    /** Of those the ones that the session holds, whatever becomes of its transaction. */
    const kept: string[] = [];
    // The pool for everything else has no statement timeout.
    if ("connectionTimeoutMillis" in this.config) snapshots.push(calls);
    let open = true;
    const free = (but: string[] = []) =>
      own
        .splice(0, own.length, ...but)
        .filter((key) => !but.includes(key))
        .forEach((key) => locks.delete(key));
    const client = {
      on: () => {},
      query: async (text: string, values: (string | string[])[] = []) => {
        if (!open) throw new Error("Client was closed");
        calls.push(text);
        if (text === "HANG") {
          return new Promise((_, reject) => (hanging = reject));
        }
        if (text === "BROKEN") throw new Error("broken");
        if (text === "ROLLBACK" || text === "COMMIT") free(kept);
        if (text.includes("pg_advisory_unlock_all")) free();
        if (text.includes("pg_advisory_lock(")) {
          for (const key of values[0]!) {
            // Of others it would wait for ever.
            expect(own).toContain(key);
            kept.push(key);
          }
        }
        if (!text.includes("pg_try_advisory")) return { rows: [] };
        const key = values[0] as string;
        const taken = !locks.has(key);
        if (taken) {
          locks.add(key);
          own.push(key);
        }
        return { rows: [{ taken }] };
      },
      release: (destroy?: boolean) => {
        calls.push(destroy ? "DESTROYED" : "RELEASED");
        this.clients.delete(client);
        if (!destroy) return;
        open = false;
        free();
        hanging?.(new Error("Connection terminated"));
      },
    };
    this.clients.add(client);
    return client;
  }
}

async function load() {
  vi.resetModules();
  vi.doMock("pg", () => ({ Pool: FakePool }));
  const db = await import("./index");
  const { openSnapshot, outsideSnapshot, SNAPSHOT_CONNECTIONS } =
    await import("./snapshot");
  const open = async (...limits: { key: string; places: number }[]) => {
    const opened = await openSnapshot(ACTOR, limits);
    if (opened.status !== "open") throw new Error(opened.key ?? "process");
    return opened.snapshot;
  };
  return { db, open, openSnapshot, outsideSnapshot, SNAPSHOT_CONNECTIONS };
}

beforeEach(() => {
  locks = new Set();
  snapshots = [];
  pooled = [];
  hanging = undefined;
  for (const name of ["DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD"]) {
    vi.stubEnv(name, "db");
  }
});
afterEach(() => {
  vi.doUnmock("pg");
  vi.unstubAllEnvs();
});

describe("a snapshot", () => {
  it("is one read-only state for all operations, also in a generator read later", async () => {
    const { db, open, outsideSnapshot } = await load();
    const snapshot = await open();
    async function* rows() {
      for (const text of ["ONE", "TWO"]) {
        await db.withActingAccount(ACTOR, (client) => client.query(text));
        await outsideSnapshot(() => db.query("FRESH"));
        yield text;
        await db.query("THREE");
      }
    }
    const read = rows();
    await snapshot.run(() => read.next());
    await db.query("BETWEEN");
    await snapshot.run(() => read.next());
    expect(snapshots).toEqual([
      [
        "BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY",
        "SELECT set_config($1, $2, true)",
        "ONE",
        "THREE",
        "TWO",
      ],
    ]);
    expect(pooled).toEqual(["FRESH", "BETWEEN", "FRESH"]);
    await snapshot.close();
    await snapshot.close();
    expect(snapshots[0]!.slice(-2)).toEqual(["ROLLBACK", "DESTROYED"]);
  });

  it("lets nothing that outlives it read another state", async () => {
    const { db, open } = await load();
    const snapshot = await open(OWN);
    const work = snapshot.run(async () => {
      await db.query("HANG").catch(() => {});
      return db.query("AFTER");
    });
    // The query has reached the connection by then.
    await vi.waitFor(() => expect(hanging).toBeDefined());
    await snapshot.close();
    await expect(work).rejects.toThrow("Client was closed");
    expect(pooled).toEqual([]);
    expect(snapshots[0]).not.toContain("ROLLBACK");
    expect(locks.size).toBe(0);
    await expect(snapshot.run(async () => 1)).rejects.toThrow("closed");
  });

  it("names the limit without a place and leaves none of its own behind", async () => {
    const { open, openSnapshot } = await load();
    const first = await open(OWN, ALL);
    expect(await openSnapshot(ACTOR, [OWN, ALL])).toEqual({
      status: "busy",
      key: "own",
    });
    const second = await open({ ...OWN, key: "other" }, ALL);
    expect(await openSnapshot(ACTOR, [{ ...OWN, key: "third" }, ALL])).toEqual({
      status: "busy",
      key: "all",
    });
    expect([...locks].some((key) => key.includes("third"))).toBe(false);
    await second.close();
    await first.close();
    expect(locks.size).toBe(0);
    await (await open(OWN, ALL)).close();
  });

  it("keeps its places when it gives up its state, but not those it frees", async () => {
    const { open, openSnapshot } = await load();
    const snapshot = await open(OWN, ALL, { key: "long", places: 1 });
    await snapshot.leave([ALL.key]);
    expect([...locks].sort()).toEqual(["snapshot:long:0", "snapshot:own:0"]);
    expect(await openSnapshot(ACTOR, [OWN])).toEqual({
      status: "busy",
      key: "own",
    });
    await snapshot.keep();
    await snapshot.close();
    expect(locks.size).toBe(0);
    expect(snapshots[0]!.slice(-5)).toEqual([
      expect.stringContaining("pg_advisory_lock("),
      "COMMIT",
      "SELECT 1",
      "SELECT pg_advisory_unlock_all()",
      "DESTROYED",
    ]);
    // Whoever goes on would run without a place.
    await expect(snapshot.keep()).rejects.toThrow("Client was closed");
  });

  it("opens no more connections than a process may have", async () => {
    const { open, openSnapshot, SNAPSHOT_CONNECTIONS } = await load();
    const opened = [];
    for (let i = 0; i < SNAPSHOT_CONNECTIONS; i++) opened.push(await open());
    expect(await openSnapshot(ACTOR, [])).toEqual({
      status: "busy",
      key: null,
    });
    await opened[0]!.close();
    await (await open()).close();
  });

  it("keeps its connection usable for nobody after a failed statement", async () => {
    const { db, open } = await load();
    const snapshot = await open(OWN);
    await expect(snapshot.run(() => db.query("BROKEN"))).rejects.toThrow(
      "broken",
    );
    await snapshot.close();
    expect(snapshots[0]!.at(-1)).toBe("DESTROYED");
    expect(locks.size).toBe(0);
  });
});
