import { afterEach, describe, expect, it, vi } from "vitest";
import { apiAppData } from "./api-data";

const answers: ((response: Response) => void)[] = [];
const asked: string[] = [];
const { signal } = new AbortController();
const data = apiAppData("app", "page");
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
