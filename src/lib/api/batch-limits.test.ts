import { beforeEach, describe, expect, it, vi } from "vitest";
import { NO_TOKEN_LIMITS } from "@/lib/rate-limit/values";

// Answers by key, and transactions that undo them.
let answers = new Map<
  string,
  { hash: string; status?: number; body?: string }
>();
vi.mock("@/lib/db", () => {
  const query = async (text: string, values: unknown[]) => {
    if (text.includes("ANY($3)")) {
      const keys = (values[2] as string[]).filter((key) => answers.has(key));
      return { rowCount: keys.length, rows: keys.map((key) => ({ key })) };
    }
    const key = String(values[2]);
    if (text.startsWith("INSERT")) {
      if (answers.has(key)) return { rowCount: 0, rows: [] };
      answers.set(key, { hash: String(values[3]) });
      return { rowCount: 1, rows: [] };
    }
    if (text.startsWith("UPDATE")) {
      const [status, body] = values.slice(3) as [number, string];
      Object.assign(answers.get(key)!, { status, body });
      return { rowCount: 1, rows: [] };
    }
    const row = answers.get(key);
    return { rowCount: row ? 1 : 0, rows: row ? [row] : [] };
  };
  const run = async (
    _actor: unknown,
    fn: (client: object) => Promise<unknown>,
  ) => {
    const before = new Map(answers);
    try {
      return await fn({ query });
    } catch (error) {
      answers = before;
      throw error;
    }
  };
  return { withActingAccount: run, withSharedTransaction: run };
});
vi.mock("@/lib/log", () => ({ log: vi.fn(), errorFields: () => ({}) }));

const { runBatch } = await import("./batch");
const { errors } = await import("./errors");

// Refused by its own handling, which is an answer like any other and gets stored.
const operation = { method: "PATCH", path: "/api/v1/none" };
const group = { atomic: true, operations: [operation, operation] };
const charge = vi.fn<(changes: number, due?: number) => Promise<void>>();
const send = async (operations: object[]) => {
  const response = await runBatch({
    request: new Request("http://app.test/api/v1/batch", {
      method: "POST",
      headers: { "Idempotency-Key": "k" },
      body: JSON.stringify({ operations }),
    }),
    auth: {
      via: "token",
      actor: { accountId: "a", tokenId: "t" },
      readOnly: false,
      chat: "none",
      rights: { delete: true, export: true, import: true, automate: false },
      limits: NO_TOKEN_LIMITS,
    },
    params: {},
    charge,
    rest: async () => {},
  });
  expect(response.status).toBe(200);
  const { results } = await response.json();
  return results as { status: number; body: { error: { limit?: object } } }[];
};
const statuses = (results: { status: number }[]) =>
  results.map(({ status }) => status);

beforeEach(() => {
  answers.clear();
  charge.mockReset();
  charge.mockResolvedValue();
});

describe("a batch and the limit of changes", () => {
  it("counts every unit before it runs, with what is still to come", async () => {
    await send([operation, group, operation]);
    expect(charge.mock.calls).toEqual([
      [1, 4],
      [2, 3],
      [1, 1],
    ]);
    charge.mockClear();
    await send([operation, group, operation]);
    expect(charge).not.toHaveBeenCalled();
  });

  it("answers 429 from the end of the limit on and goes on there", async () => {
    const limit = { name: "changes" as const, value: 1 };
    charge
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(errors.rateLimited(4, limit));
    const cut = await send([operation, group, operation]);
    expect(statuses(cut)).toEqual([400, 429, 429, 429]);
    for (const { body } of cut.slice(1)) {
      expect(body.error.limit).toEqual({ ...limit, retryAfter: 4 });
    }
    // The last one was not even tried.
    expect(charge).toHaveBeenCalledTimes(2);

    charge.mockClear();
    const whole = await send([operation, group, operation]);
    expect(statuses(whole)).toEqual([400, 400, 409, 400]);
    expect(whole[0]).toEqual(cut[0]);
    expect(charge.mock.calls).toEqual([
      [2, 3],
      [1, 1],
    ]);
  });

  it("tells a fault of the counting apart from the limit", async () => {
    charge.mockRejectedValueOnce(new Error("gone"));
    expect(statuses(await send([group, operation]))).toEqual([500, 500, 400]);
  });
});
