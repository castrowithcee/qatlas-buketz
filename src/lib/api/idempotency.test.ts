import { beforeEach, describe, expect, it, vi } from "vitest";

// A table with one row per key and transactions that undo it: enough to see what is executed,
// stored and rolled back. Waiting and uniqueness of the real table are covered by the
// integration test.
type Row = { hash: string; status: number | null; body: string | null };
let rows = new Map<string, Row>();
vi.mock("@/lib/db", () => ({
  withSharedTransaction: async (
    _actor: unknown,
    fn: (client: object) => Promise<unknown>,
  ) => {
    const before = new Map([...rows].map(([k, row]) => [k, { ...row }]));
    const query = async (text: string, values: unknown[]) => {
      const id = JSON.stringify(values.slice(0, 3));
      if (text.startsWith("INSERT")) {
        if (rows.has(id)) return { rowCount: 0, rows: [] };
        rows.set(id, { hash: String(values[3]), status: null, body: null });
        return { rowCount: 1, rows: [] };
      }
      if (text.startsWith("UPDATE")) {
        const [status, body] = values.slice(3) as [number, string | null];
        Object.assign(rows.get(id)!, { status, body });
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 1, rows: [rows.get(id)] };
    };
    try {
      return await fn({ query });
    } catch (error) {
      rows = before;
      throw error;
    }
  },
}));

const { runIdempotent } = await import("./idempotency");
const { errors } = await import("./errors");

const actor = { accountId: "a", tokenId: "t" };
const request = (key: string | null, body = "{}", headers = {}) =>
  new Request("http://app.test/api/v1/x?y=1", {
    method: "PATCH",
    body,
    headers: {
      ...(key === null ? {} : { "Idempotency-Key": key }),
      ...headers,
    },
  });

beforeEach(() => rows.clear());

describe("runIdempotent", () => {
  it("refuses a missing or malformed key without executing", async () => {
    const run = vi.fn();
    await expect(
      runIdempotent(request(null), actor, run),
    ).rejects.toMatchObject({
      init: { status: 400, code: "idempotency_key_required" },
    });
    for (const key of ["", "a b", "x".repeat(201)]) {
      await expect(
        runIdempotent(request(key), actor, run),
      ).rejects.toMatchObject({
        init: { status: 400, field: "Idempotency-Key" },
      });
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("answers a repetition from the store, also without a body", async () => {
    let n = 0;
    const run = vi.fn(() => Response.json({ n: ++n }, { status: 201 }));
    const first = await runIdempotent(request("k"), actor, run);
    const second = await runIdempotent(request("k"), actor, run);
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(await second.text()).toBe(await first.text());
    expect(second.headers.get("content-type")).toBe("application/json");
    expect(run).toHaveBeenCalledOnce();

    const empty = vi.fn(() => new Response(null, { status: 204 }));
    await runIdempotent(request("none"), actor, empty);
    expect((await runIdempotent(request("none"), actor, empty)).status).toBe(
      204,
    );
    expect(empty).toHaveBeenCalledOnce();
  });

  it("refuses the key for another body or If-Match, but not for another actor", async () => {
    const run = vi.fn(() => Response.json({}));
    await runIdempotent(request("k"), actor, run);
    for (const other of [
      request("k", '{"a":1}'),
      request("k", "{}", { "If-Match": "2" }),
    ]) {
      await expect(runIdempotent(other, actor, run)).rejects.toMatchObject({
        init: { status: 422, code: "idempotency_key_reused" },
      });
    }
    expect(run).toHaveBeenCalledOnce();
    await runIdempotent(request("k"), { accountId: "a" }, run);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("stores a refusal, so that a repetition does not suddenly succeed", async () => {
    const run = vi
      .fn<() => Response>(() => Response.json({}))
      .mockImplementationOnce(() => {
        throw errors.versionConflict(7);
      });
    for (let i = 0; i < 2; i++) {
      const response = await runIdempotent(request("k"), actor, run);
      expect(response.status).toBe(409);
      expect((await response.json()).error).toMatchObject({
        code: "version_conflict",
        currentVersion: 7,
      });
    }
    expect(run).toHaveBeenCalledOnce();
  });

  it("keeps nothing of a fault or a limit, so that a repetition executes", async () => {
    for (const error of [new Error("boom"), errors.rateLimited(1)]) {
      rows.clear();
      const run = vi
        .fn<() => Response>(() => Response.json({}))
        .mockImplementationOnce(() => {
          throw error;
        });
      await expect(runIdempotent(request("k"), actor, run)).rejects.toBe(error);
      expect((await runIdempotent(request("k"), actor, run)).status).toBe(200);
    }
  });
});
