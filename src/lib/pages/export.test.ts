import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConversionError } from "./collab/process-pool";

const PAGE = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const PLACE = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e11";
const SEEN = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e12";
const HIDDEN = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e13";
const ACTOR = { accountId: PAGE };

const pause = vi.fn(async () => {});
vi.mock("node:timers/promises", () => ({ setTimeout: pause }));
const log = vi.fn();
vi.mock("@/lib/log", async (original) => ({
  ...(await original<typeof import("@/lib/log")>()),
  log,
}));
const query = vi.fn();
vi.mock("@/lib/db", () => ({
  withActingAccount: (_actor: unknown, fn: (client: object) => unknown) =>
    fn({ query }),
}));
const openPage = vi.fn();
const hideTargets = vi.fn();
vi.mock("./collab", () => ({ ConversionError, openPage, hideTargets }));
const selectRevision = vi.fn();
vi.mock("./content-sql", () => ({ selectRevision }));
const selectTitles = vi.fn();
vi.mock("./content-titles", () => ({ selectTitles }));
const { readPageForExport } = await import("./export");

const read = () => readPageForExport(ACTOR, PAGE);
const bytes = (text: string) => new TextEncoder().encode(text);
const opened = (text: string, targets: object[] = []) => ({
  ok: true,
  page: bytes(text),
  targets,
});
const source = { format: 1, updates: [] };
const failure = (code: ConstructorParameters<typeof ConversionError>[0]) =>
  new ConversionError(code);
const UNREADABLE = { content: null, contentUnreadable: true };

beforeEach(() => {
  vi.resetAllMocks();
  selectRevision.mockResolvedValue({ placeId: PLACE, source });
  openPage.mockResolvedValue(opened("{}"));
  query.mockResolvedValue({ rows: [] });
});

describe("the content of a page", () => {
  it("is taken as it is when it points to nothing", async () => {
    expect(await read()).toEqual({ content: "{}", contentUnreadable: false });
    expect(openPage).toHaveBeenCalledExactlyOnceWith(source);
    expect(hideTargets).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it("keeps no target in a personal area, although the actor sees it", async () => {
    const page = { kind: "page", id: SEEN };
    openPage.mockResolvedValue(opened("all", [page]));
    selectTitles.mockResolvedValue([{ ...page, title: "S" }]);
    query.mockResolvedValue({ rows: [{ id: SEEN }] });
    hideTargets.mockResolvedValue(bytes("none"));
    expect(await read()).toEqual({ content: "none", contentUnreadable: false });
    expect(hideTargets).toHaveBeenCalledWith({
      page: bytes("all"),
      visible: [],
    });
  });

  it("keeps the targets that the actor sees, bases as well", async () => {
    const page = { kind: "page", id: SEEN };
    const targets = [
      page,
      { kind: "page", id: HIDDEN },
      { kind: "base", id: SEEN.toUpperCase() },
      { kind: "base", id: HIDDEN },
      { kind: "base", id: "no-uuid" },
    ];
    openPage.mockResolvedValue(opened("all", targets));
    selectTitles.mockResolvedValue([
      { ...page, title: "S" },
      // Deleted for good.
      { ...targets[1], title: null },
    ]);
    query.mockImplementation(async (sql: string) => ({
      rows: sql.includes("FROM base") ? [{ id: SEEN }] : [],
    }));
    hideTargets.mockResolvedValue(bytes("some"));
    expect(await read()).toEqual({ content: "some", contentUnreadable: false });
    expect(selectTitles).toHaveBeenCalledWith({ query }, PLACE, targets);
    expect(query.mock.lastCall![1]).toEqual([[SEEN.toUpperCase(), HIDDEN]]);
    expect(hideTargets.mock.lastCall![0].visible).toEqual([
      expect.objectContaining(page),
      targets[2],
    ]);
  });
});

describe("content that is broken for good", () => {
  it.each([
    ["incomplete", () => selectRevision.mockResolvedValue({ source: null })],
    [
      "invalid_state",
      () =>
        openPage.mockResolvedValue({
          ok: false,
          error: { code: "invalid_state" },
        }),
    ],
    [
      "conversion_failed",
      () =>
        openPage
          .mockRejectedValueOnce(failure("conversion_failed"))
          .mockRejectedValueOnce(failure("conversion_failed")),
    ],
    [
      "conversion_timeout",
      () => {
        openPage.mockResolvedValue(
          opened(`{"title":"Geheim"}`, [{ kind: "page", id: HIDDEN }]),
        );
        selectTitles.mockResolvedValue([]);
        hideTargets.mockRejectedValue(failure("conversion_timeout"));
      },
    ],
  ])("is left out and logged as %s", async (code, breaks) => {
    breaks();
    expect(await read()).toEqual(UNREADABLE);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "error",
      "content left out of an export",
      { page: PAGE, code },
    );
  });
});

describe("what may pass", () => {
  it("is waited for, but not for ever", async () => {
    openPage
      .mockRejectedValueOnce(failure("conversion_busy"))
      .mockRejectedValueOnce(failure("conversion_busy"));
    expect(await read()).toMatchObject({ content: "{}" });
    expect(pause).toHaveBeenCalledTimes(2);

    openPage.mockRejectedValue(failure("conversion_busy"));
    await expect(read()).rejects.toThrow("conversion_busy");
  });

  it("is tried once more, and ends the export when nothing can be converted", async () => {
    openPage.mockRejectedValueOnce(failure("conversion_failed"));
    expect(await read()).toMatchObject({ content: "{}" });

    openPage.mockRejectedValue(failure("conversion_failed"));
    await expect(read()).rejects.toThrow("conversion_failed");
    expect(log).not.toHaveBeenCalled();
  });

  it("ends the export with an error of the database or a page that is gone", async () => {
    selectRevision.mockResolvedValueOnce(null);
    await expect(read()).rejects.toThrow("cannot be read");
    selectRevision.mockRejectedValueOnce(new Error("connection lost"));
    await expect(read()).rejects.toThrow("connection lost");
    openPage.mockResolvedValue(opened("{}", [{ kind: "page", id: SEEN }]));
    selectTitles.mockRejectedValueOnce(new Error("connection lost"));
    await expect(read()).rejects.toThrow("connection lost");
    expect(log).not.toHaveBeenCalled();
  });
});
