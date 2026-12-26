import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A table with one row per key and transactions that undo it: enough to see what is executed,
// stored and rolled back. Waiting and uniqueness of the real table are covered by the
// integration test.
type Row = { hash: string; status: number | null; body: string | null };
let rows = new Map<string, Row>();
vi.mock("@/lib/db", () => {
  const withTransaction = async (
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
  };
  return {
    withSharedTransaction: withTransaction,
    withActingAccount: withTransaction,
  };
});

const { runIdempotent, runPrepared, runUpload } = await import("./idempotency");
const { errors } = await import("./errors");

const charge = vi.fn(async () => {});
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

beforeEach(() => {
  rows.clear();
  charge.mockReset();
});

describe("runIdempotent", () => {
  it("refuses a missing or malformed key without executing", async () => {
    const run = vi.fn();
    await expect(
      runIdempotent(request(null), actor, run, charge),
    ).rejects.toMatchObject({
      init: { status: 400, code: "idempotency_key_required" },
    });
    for (const key of ["", "a b", "x".repeat(201)]) {
      await expect(
        runIdempotent(request(key), actor, run, charge),
      ).rejects.toMatchObject({
        init: { status: 400, field: "Idempotency-Key" },
      });
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("answers a repetition from the store, also without a body", async () => {
    let n = 0;
    const run = vi.fn(() => Response.json({ n: ++n }, { status: 201 }));
    const first = await runIdempotent(request("k"), actor, run, charge);
    const second = await runIdempotent(request("k"), actor, run, charge);
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(await second.text()).toBe(await first.text());
    expect(second.headers.get("content-type")).toBe("application/json");
    expect(run).toHaveBeenCalledOnce();

    const empty = vi.fn(() => new Response(null, { status: 204 }));
    await runIdempotent(request("none"), actor, empty, charge);
    expect(
      (await runIdempotent(request("none"), actor, empty, charge)).status,
    ).toBe(204);
    expect(empty).toHaveBeenCalledOnce();
  });

  it("refuses the key for another body or If-Match, but not for another actor", async () => {
    const run = vi.fn(() => Response.json({}));
    await runIdempotent(request("k"), actor, run, charge);
    for (const other of [
      request("k", '{"a":1}'),
      request("k", "{}", { "If-Match": "2" }),
    ]) {
      await expect(
        runIdempotent(other, actor, run, charge),
      ).rejects.toMatchObject({
        init: { status: 422, code: "idempotency_key_reused" },
      });
    }
    expect(run).toHaveBeenCalledOnce();
    await runIdempotent(request("k"), { accountId: "a" }, run, charge);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("stores a refusal, so that a repetition does not suddenly succeed", async () => {
    const run = vi
      .fn<() => Response>(() => Response.json({}))
      .mockImplementationOnce(() => {
        throw errors.versionConflict(7);
      });
    for (let i = 0; i < 2; i++) {
      const response = await runIdempotent(request("k"), actor, run, charge);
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
      await expect(
        runIdempotent(request("k"), actor, run, charge),
      ).rejects.toBe(error);
      expect(
        (await runIdempotent(request("k"), actor, run, charge)).status,
      ).toBe(200);
    }
  });
});

describe("charge", () => {
  it("comes before the write and only without a stored answer", async () => {
    const run = vi.fn(() => {
      expect(charge).toHaveBeenCalledOnce();
      return Response.json({});
    });
    await runIdempotent(request("k"), actor, run, charge);
    await runIdempotent(request("k"), actor, run, charge);
    await expect(
      runIdempotent(request("k", "[]"), actor, run, charge),
    ).rejects.toMatchObject({ init: { status: 422 } });
    expect(run).toHaveBeenCalledOnce();
    expect(charge).toHaveBeenCalledOnce();
  });

  it("keeps nothing when it refuses, so that a repetition executes", async () => {
    const refused = errors.rateLimited(1);
    charge.mockRejectedValueOnce(refused);
    const run = vi.fn(() => Response.json({}));
    const call = () => runIdempotent(request("k"), actor, run, charge);
    await expect(call()).rejects.toBe(refused);
    expect(run).not.toHaveBeenCalled();
    expect((await call()).status).toBe(200);
  });
});

describe("runPrepared", () => {
  it("does the long work once for a repetition and leaves the body to it", async () => {
    let n = 0;
    const call = (body = "{}") => {
      const sent = request("k", body);
      return runPrepared(
        sent,
        actor,
        async () => {
          const text = await sent.text();
          n += 1;
          return () => Response.json({ text });
        },
        charge,
      );
    };
    const first = await call();
    expect(await first.clone().json()).toEqual({ text: "{}" });
    expect(await (await call()).text()).toBe(await first.text());
    expect(n).toBe(1);
    await expect(call('{"a":1}')).rejects.toMatchObject({
      init: { code: "idempotency_key_reused" },
    });
    expect(n).toBe(1);
  });

  it("stores a refusal of the long work, but not that there was no capacity", async () => {
    const begin = vi
      .fn<() => Promise<() => Response>>(async () => () => Response.json({}))
      .mockRejectedValueOnce(errors.unavailable())
      .mockRejectedValueOnce(errors.notFound());
    const call = () => runPrepared(request("k"), actor, begin, charge);
    await expect(call()).rejects.toMatchObject({ init: { status: 503 } });
    expect((await call()).status).toBe(404);
    expect((await call()).status).toBe(404);
    expect(begin).toHaveBeenCalledTimes(2);
  });
});

describe("runUpload", () => {
  const upload = (content: string, key: string | null = "k", name = "a") =>
    new Request(`http://app.test/api/v1/files?name=${name}`, {
      method: "POST",
      body: content,
      headers: key === null ? {} : { "Idempotency-Key": key },
    });
  /** Steps that keep what is stored and released, like the real ones. */
  function storage() {
    const stored = new Set<number>();
    const released: string[] = [];
    let n = 0;
    return {
      maxBytes: 100,
      charge,
      stored,
      released,
      begin: vi.fn(async () => {
        stored.add(++n);
        return n;
      }),
      receive: vi.fn(async (_id: number, body: AsyncIterable<Uint8Array>) => {
        const chunks: Uint8Array[] = [];
        for await (const chunk of body) chunks.push(chunk);
        const content = Buffer.concat(chunks);
        const sha256 = createHash("sha256").update(content).digest("hex");
        return { sha256, text: content.toString() };
      }),
      release: vi.fn(async (id: number, { text }: { text: string }) => {
        released.push(text);
        return Response.json({ id }, { status: 201 });
      }),
      discard: vi.fn(async (id: number) => {
        stored.delete(id);
      }),
    };
  }

  it("does not even begin without a key", async () => {
    const steps = storage();
    await expect(
      runUpload(upload("x", null), actor, steps),
    ).rejects.toMatchObject({ init: { code: "idempotency_key_required" } });
    expect(steps.begin).not.toHaveBeenCalled();
  });

  it("reads the body before it answers that the limit is used up", async () => {
    const steps = storage();
    const refused = errors.rateLimited(1);
    charge.mockRejectedValueOnce(refused);
    const { request, left } = inParts(10);
    await expect(runUpload(request, actor, steps)).rejects.toBe(refused);
    expect(left()).toBe(0);
    expect(steps.begin).not.toHaveBeenCalled();
  });

  it("answers a repetition from the store without storing it again", async () => {
    const steps = storage();
    const first = await runUpload(upload("x"), actor, steps);
    expect(first.status).toBe(201);
    const second = await runUpload(upload("x"), actor, steps);
    expect(second.status).toBe(201);
    expect(await second.json()).toEqual(await first.json());
    expect(steps.begin).toHaveBeenCalledOnce();
    expect(steps.discard).not.toHaveBeenCalled();
    expect(steps.released).toEqual(["x"]);
  });

  it("refuses the key for another content or other metadata", async () => {
    const steps = storage();
    await runUpload(upload("x"), actor, steps);
    for (const other of [upload("y"), upload("x", "k", "b")]) {
      await expect(runUpload(other, actor, steps)).rejects.toMatchObject({
        init: { status: 422, code: "idempotency_key_reused" },
      });
    }
    // Nor for a request of another kind.
    await expect(
      runIdempotent(request("k"), actor, () => Response.json({}), charge),
    ).rejects.toMatchObject({ init: { code: "idempotency_key_reused" } });
    expect(steps.released).toEqual(["x"]);
  });

  it("releases one of several at the same time and discards the others", async () => {
    for (const [content, outcome] of [
      ["x", 201],
      ["y", "idempotency_key_reused"],
    ] as const) {
      rows.clear();
      const steps = storage();
      // The second is inside while the first runs from start to end.
      let begun = () => {};
      const waiting = new Promise<void>((resolve) => (begun = resolve));
      let go = () => {};
      const gate = new Promise<void>((resolve) => (go = resolve));
      const second = runUpload(upload(content), actor, {
        ...steps,
        receive: async (id: number, body: AsyncIterable<Uint8Array>) => {
          begun();
          await gate;
          return steps.receive(id, body);
        },
      }).then(
        ({ status }) => status,
        (error) => error.init.code,
      );
      await waiting;
      expect((await runUpload(upload("x"), actor, steps)).status).toBe(201);
      go();
      expect(await second).toBe(outcome);
      expect(steps.released).toEqual(["x"]);
      expect([...steps.stored]).toEqual([2]);
    }
  });

  it("keeps a refusal before the content for every content", async () => {
    const steps = storage();
    steps.begin.mockRejectedValueOnce(errors.notFound());
    for (const content of ["x", "x", "y"]) {
      const response = await runUpload(upload(content), actor, steps);
      expect(response.status).toBe(404);
    }
    expect(steps.begin).toHaveBeenCalledOnce();
    expect(steps.receive).not.toHaveBeenCalled();
  });

  /** An upload of parts of 10 bytes, and how many of them were not read. */
  function inParts(count: number, name?: string) {
    let left = count;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (left === 0) return controller.close();
          left -= 1;
          controller.enqueue(new Uint8Array(10));
        },
      },
      { highWaterMark: 0 },
    );
    const { url, method, headers } = upload("", "k", name);
    const init = { method, headers, body, duplex: "half" };
    return { request: new Request(url, init), left: () => left };
  }

  it("reads the body before it answers the first refusal, up to the limit", async () => {
    const steps = storage();
    for (const [error, count, unread] of [
      [errors.notFound(), 10, 0],
      [errors.forbidden(), 20, 9],
      // The announced length was enough to refuse it.
      [errors.tooLarge("m", "body", "n"), 20, 20],
    ] as const) {
      rows.clear();
      const { request, left } = inParts(count);
      let unreadAtBegin = 0;
      steps.begin.mockImplementationOnce(async () => {
        unreadAtBegin = left();
        throw error;
      });
      const { status } = await runUpload(request, actor, steps);
      expect([status, unreadAtBegin, left()]).toEqual([
        error.init.status,
        count,
        unread,
      ]);
    }
    expect(steps.receive).not.toHaveBeenCalled();
  });

  it("reads the body before it answers a repetition, up to the limit", async () => {
    const steps = storage();
    await runUpload(upload("x"), actor, steps);
    for (const [count, name, unread] of [
      [10, "a", 0],
      [10, "b", 0],
      [20, "a", 9],
      [20, "b", 9],
    ] as const) {
      const { request, left } = inParts(count, name);
      await expect(runUpload(request, actor, steps)).rejects.toMatchObject({
        init: { code: "idempotency_key_reused" },
      });
      expect(left()).toBe(unread);
    }

    rows.clear();
    steps.begin.mockRejectedValueOnce(errors.notFound());
    await runUpload(upload("x"), actor, steps);
    // Once stored before the lookup, once between that and begin.
    for (const meanwhile of [false, true]) {
      if (meanwhile) {
        rows.clear();
        steps.begin.mockImplementationOnce(async () => {
          steps.begin.mockRejectedValueOnce(errors.notFound());
          await runUpload(upload("x"), actor, steps);
          throw errors.notFound();
        });
      }
      const { request, left } = inParts(10);
      expect((await runUpload(request, actor, steps)).status).toBe(404);
      expect(left()).toBe(0);
    }
  });

  it("answers with the success that made its own refusal, not with that", async () => {
    const steps = storage();
    // The same request succeeds between the lookup and begin.
    steps.begin.mockImplementationOnce(async () => {
      await runUpload(upload("x"), actor, steps);
      throw errors.versionConflict(2);
    });
    const response = await runUpload(upload("x"), actor, steps);
    expect(response.status).toBe(201);
    expect(steps.released).toEqual(["x"]);
  });

  it("discards what is refused or fails after it began", async () => {
    const tooLarge = errors.tooLarge("m", "body", "n");
    for (const step of ["receive", "release"] as const) {
      for (const error of [tooLarge, new Error("boom")]) {
        rows.clear();
        const steps = storage();
        steps[step].mockRejectedValueOnce(error);
        const attempt = runUpload(upload("x"), actor, steps);
        if (error === tooLarge) expect((await attempt).status).toBe(413);
        else await expect(attempt).rejects.toBe(error);
        expect(steps.discard).toHaveBeenCalledOnce();
        expect(steps.stored.size).toBe(0);
        // A refusal stays the answer, a fault can be repeated.
        const again = await runUpload(upload("x"), actor, steps);
        expect(again.status).toBe(error === tooLarge ? 413 : 201);
      }
    }
  });

  it("answers even when discarding fails", async () => {
    const steps = storage();
    steps.release.mockRejectedValueOnce(errors.forbidden());
    steps.discard.mockRejectedValueOnce(new Error("storage is gone"));
    vi.spyOn(console, "log").mockImplementation(() => {});
    expect((await runUpload(upload("x"), actor, steps)).status).toBe(403);
    vi.restoreAllMocks();
  });
});
