import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("@/lib/db", () => ({ query: (...args: unknown[]) => query(...args) }));

const { noteFileOpened, writeFileOpens } = await import("./opens");
const { fileContentResponse } =
  await import("@/app/api/v1/files/content-answer");

const counted = () =>
  query.mock.calls.map(([, [day, files, , opens]]) => [day, files, opens]);

beforeEach(async () => {
  await writeFileOpens();
  query.mockReset().mockResolvedValue({ rows: [] });
});

describe("counting opened files", () => {
  it("writes the files of a day together, with the time of the first", async () => {
    const first = new Date("2026-12-24T23:59:58Z");
    noteFileOpened("a", first);
    noteFileOpened("A", new Date("2026-12-24T23:59:59Z"));
    noteFileOpened("b", first);
    noteFileOpened("a", new Date("2026-12-25T00:00:01Z"));
    expect(query).not.toHaveBeenCalled();
    await writeFileOpens();
    expect(counted()).toEqual([
      ["2026-12-24", ["a", "b"], [2, 1]],
      ["2026-12-25", ["a"], [1]],
    ]);
    expect(query.mock.calls[0]![1][2]).toEqual([
      first.toISOString(),
      first.toISOString(),
    ]);
    query.mockClear();
    await writeFileOpens();
    expect(query).not.toHaveBeenCalled();
  });

  it("drops what cannot be written", async () => {
    query.mockRejectedValue(new Error("down"));
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    noteFileOpened("a");
    await expect(writeFileOpens()).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
    query.mockReset().mockResolvedValue({ rows: [] });
    await writeFileOpens();
    expect(query).not.toHaveBeenCalled();
  });
});

describe("delivering a content", () => {
  const deliver = (headers: Record<string, string>, method = "GET") =>
    fileContentResponse(
      new Request("http://x/", { method, headers }),
      {
        name: "film.mp4",
        contentType: "video/mp4",
        size: 100,
        open: async () =>
          (await import("node:stream")).Readable.from([Buffer.from("x")]),
      },
      '"1"',
      true,
      "film",
    );

  it("counts once, however many parts a player asks for", async () => {
    for (const range of ["bytes=0-1", "bytes=0-", "bytes=50-", "bytes=-10"]) {
      expect((await deliver({ Range: range })).status).toBe(206);
    }
    await deliver({ Range: "bytes=200-" });
    await deliver({}, "HEAD");
    await writeFileOpens();
    expect(counted().map(([, ...rest]) => rest)).toEqual([[["film"], [1]]]);
  });
});
