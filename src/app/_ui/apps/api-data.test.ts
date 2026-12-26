import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiAppData, publicAppData, readAppData } from "./api-data";

const answers: ((response: Response) => void)[] = [];
const asked: string[] = [];
const { signal } = new AbortController();
const data = apiAppData("app", "page", { id: "me", name: "Ich" });
const answer = (body: object, status = 200) =>
  answers.shift()!(Response.json(body, { status }));
const settle = () => new Promise((resolve) => setTimeout(resolve));

vi.stubGlobal("fetch", (path: string) => {
  asked.push(path);
  return new Promise<Response>((resolve) => answers.push(resolve));
});
afterEach(() => {
  asked.length = 0;
});

describe("what an app asks the server for", () => {
  it("names the app, the page and the block", async () => {
    const found = data.entries(
      "block",
      {
        limit: 20,
        cursor: "c",
        filter: { match: "all", conditions: [] },
        sort: [
          { fieldId: "f", descending: true },
          { fieldId: "g", descending: false },
        ],
      },
      signal,
    );
    const { pathname, searchParams } = new URL(asked[0]!, "http://x");
    expect(pathname).toBe("/api/v1/apps/app/pages/page/blocks/block/entries");
    expect(Object.fromEntries(searchParams)).toEqual({
      limit: "20",
      cursor: "c",
      filter: '{"match":"all","conditions":[]}',
      sort: "values.f,values.g",
      order: "desc,asc",
    });
    answer({ data: [{ id: "e" }], nextCursor: "d" });
    expect(await found).toEqual({ items: [{ id: "e" }], next: "d" });
  });

  it("is nothing where the server finds nothing, and fails with every other answer", async () => {
    const hidden = data.summary("block", signal);
    answer({}, 404);
    expect(await hidden).toBeNull();
    const failed = data.chart("block", signal);
    answer({}, 500);
    await expect(failed).rejects.toThrow("500");
  });

  it("goes to another address in the same way, where nothing can be changed", async () => {
    const onGone = vi.fn();
    const other = readAppData("/woanders/pages/page", onGone);
    expect(other.edit).toBeUndefined();
    expect(other.fileUrl("block", "e", "f")).toBe(
      "/woanders/pages/page/blocks/block/entries/e/files/f/content",
    );
    const found = other.chart("block", signal);
    expect(asked).toEqual(["/woanders/pages/page/blocks/block/chart"]);
    answer({ count: 1 });
    expect(await found).toEqual({ count: 1 });
    expect(onGone).not.toHaveBeenCalled();
    const gone = other.entries(null, { limit: 5 }, signal);
    answer({}, 404);
    expect(await gone).toBeNull();
    expect(onGone).toHaveBeenCalledOnce();
  });

  it("is never more than three things at once", async () => {
    const all = Promise.allSettled(
      Array.from({ length: 5 }, (_, n) => data.chart(`b${n}`, signal)),
    );
    await settle();
    expect(asked).toHaveLength(3);
    answer({});
    await settle();
    expect(asked).toHaveLength(4);
    answer({}, 500);
    await settle();
    expect(asked).toHaveLength(5);
    while (answers.length > 0) answer({});
    expect((await all).map(({ status }) => status)).toEqual([
      "fulfilled",
      "rejected",
      "fulfilled",
      "fulfilled",
      "fulfilled",
    ]);
  });
});

describe("a change through an app", () => {
  const sent: { path: string; init: RequestInit }[] = [];
  const replies: (() => Promise<Response>)[] = [];
  const reply = (status: number, body: object) =>
    replies.push(async () => Response.json(body, { status }));
  const change = (state = "s", value = 80) =>
    data.edit!.change(null, "e", { state, values: { f: value } });
  const keyOf = (n: number) =>
    (sent[n]!.init.headers as Record<string, string>)["Idempotency-Key"];

  beforeEach(() => {
    sent.length = 0;
    replies.length = 0;
    vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
      sent.push({ path, init });
      return replies.shift()!();
    });
  });

  it("goes to the page or the block, with the state it is based on", async () => {
    reply(200, { entry: { id: "e" } });
    expect(await change()).toEqual({ status: "changed", entry: { id: "e" } });
    expect(sent[0]!.path).toBe("/api/v1/apps/app/pages/page/entries/e");
    expect(sent[0]!.init).toMatchObject({
      method: "PATCH",
      body: '{"state":"s","values":{"f":80}}',
    });
    reply(200, { entry: null });
    expect(
      await data.edit!.change("block", "e", { state: "s", values: {} }),
    ).toEqual({ status: "changed", entry: null });
    expect(sent[1]!.path).toBe(
      "/api/v1/apps/app/pages/page/blocks/block/entries/e",
    );
  });

  it("has the same key again until there is an answer", async () => {
    replies.push(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(change()).rejects.toThrow();
    // The answer breaks off on the way.
    replies.push(async () => new Response('{"entry":'));
    await expect(change()).rejects.toThrow();
    reply(503, {});
    await expect(change()).rejects.toThrow("503");
    reply(200, { entry: null });
    await change("s", 81);
    reply(200, { entry: null });
    await change();
    reply(200, { entry: null });
    await change();
    const [first, second, third, other, last, next] = [0, 1, 2, 3, 4, 5].map(
      keyOf,
    );
    expect([second, third, last]).toEqual([first, first, first]);
    expect(other).not.toBe(first);
    // The same change later on is another one.
    expect(next).not.toBe(first);
  });

  it("tells what came of it", async () => {
    reply(409, { error: { code: "state_conflict", entry: { id: "e" } } });
    expect(await change()).toEqual({ status: "conflict", entry: { id: "e" } });
    reply(400, { error: { code: "invalid_request" } });
    expect(await change()).toEqual({ status: "invalid" });
    for (const status of [403, 404]) {
      reply(status, { error: { code: "forbidden" } });
      expect(await change()).toEqual({ status: "refused" });
    }
  });
});

it("does not ask for an entry that no address of one can name", async () => {
  asked.length = 0;
  expect(await data.entry("../../me", signal)).toBeNull();
  expect(asked).toEqual([]);
});

it("tells what came of a sent form, and fails when nothing did", async () => {
  let next: Response;
  vi.stubGlobal("fetch", async () => next);
  const send = () => data.edit!.send!("b", { f: "x" }, "key-1");
  const cases = [
    [204, null, { status: "sent" }],
    [401, {}, { status: "later" }],
    [429, {}, { status: "later" }],
    [403, {}, { status: "refused" }],
    [404, {}, { status: "gone" }],
    [409, { error: { code: "form_unavailable" } }, { status: "closed" }],
    [
      400,
      { error: { field: "values.f" } },
      { status: "invalid", fieldId: "f" },
    ],
  ] as const;
  for (const [status, body, expected] of cases) {
    next = body
      ? Response.json(body, { status })
      : new Response(null, { status });
    expect(await send()).toEqual(expected);
  }
  next = Response.json({}, { status: 500 });
  await expect(send()).rejects.toThrow("500");
});

describe("what a public app asks the server for", () => {
  it("knows no account, and sends its forms to the paths for everybody", async () => {
    vi.stubGlobal("fetch", (path: string) => {
      asked.push(path);
      return new Promise<Response>((resolve) => answers.push(resolve));
    });
    const { edit, forms, entries } = publicAppData(
      { id: "app", address: "weinprobe" },
      "page",
    );
    expect(edit).toBeUndefined();
    expect(forms!.inputsKey).toBe("ohne-konto:app:app:page:page:");
    const at = "/app-daten/app/pages/page/blocks/form";
    void entries("form", { limit: 1 }, signal);
    const names = forms!.choices!("form", "f", "ries");
    const sent = forms!.send!("form", {}, "k", { proof: "p", trap: "" });
    void forms!.guard("form").get();
    expect(forms!.guard("form")).toBe(forms!.guard("form"));
    const own = forms!.own("form");
    expect(forms!.own("form")).toBe(own);
    vi.stubGlobal("window", { location: new URL("http://app.test/a/x?y#z") });
    expect(own.addressOf("s")).toBe(
      "http://app.test/a/weinprobe/page#angaben=form.s",
    );
    expect(asked).toEqual([
      `${at}/entries?limit=1`,
      `${at}/fields/f/choices?q=ries`,
      `${at}/submissions`,
      `${at}/challenge`,
    ]);
    answer({ data: [], nextCursor: null });
    answer({ data: [{ id: "1", name: "Riesling" }], more: false });
    answer({}, 404);
    expect(await names).toEqual({
      ...{ data: [{ id: "1", name: "Riesling" }], more: false },
    });
    expect(await sent).toEqual({ status: "gone" });
  });
});
