import { beforeEach, describe, expect, it, vi } from "vitest";
import { getSessionActor } from "@/lib/auth/access";
import {
  copyPages,
  getPageCreation,
  getPageView,
  listPageMoveTargets,
  movePage,
  movePageToPlace,
  preparePagesCopy,
  previewPageMove,
  publicReturnOf,
  restorePage,
} from "@/lib/pages";
import { readPublicMarks } from "@/lib/shares";
import { pageAction } from "./page-actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth/access", () => ({ getSessionActor: vi.fn() }));
vi.mock("@/lib/db", () => ({}));
vi.mock("@/lib/pages", () => ({
  PAGE_TITLE_MAX_LENGTH: 200,
  copyPages: vi.fn(),
  getPageCreation: vi.fn(),
  getPageView: vi.fn(),
  listPageMoveTargets: vi.fn(),
  movePage: vi.fn(),
  movePageToPlace: vi.fn(),
  preparePagesCopy: vi.fn(),
  previewPageMove: vi.fn(),
  publicReturnOf: vi.fn(),
  restorePage: vi.fn(),
}));
const discardCopies = vi.hoisted(() => vi.fn());
vi.mock("@/lib/files", () => ({ discardCopies }));
vi.mock("@/lib/pages/collab", () => ({
  ConversionError: class extends Error {},
}));
vi.mock("@/lib/shares", async () => ({
  ...(await import("@/lib/shares/public-tree")),
  readPublicMarks: vi.fn(),
}));

/** The page lies below "open", which is public, only while `under` says so. */
let under: string[] = [];
const ask = (fields: Record<string, string>) => {
  const form = new FormData();
  const all = { workspaceId: "w", teamspaceId: "t", pageId: "p", version: "1" };
  for (const [name, value] of Object.entries({ ...all, ...fields })) {
    form.set(name, value);
  }
  return pageAction(null, form);
};
const NOW = "Die Seite ist jetzt öffentlich lesbar, auch ohne Konto.";

beforeEach(() => {
  vi.resetAllMocks();
  under = [];
  vi.mocked(getSessionActor).mockResolvedValue({ accountId: "a" });
  vi.mocked(getPageCreation).mockResolvedValue({ workspaceId: "w" } as never);
  vi.mocked(getPageView).mockImplementation(
    async () =>
      ({
        id: "p",
        title: "Preise",
        ancestors: under.map((id) => ({ id })),
      }) as never,
  );
  vi.mocked(readPublicMarks).mockResolvedValue({
    teamspaces: [],
    pages: ["open"],
  });
  vi.mocked(movePage).mockImplementation(async (_, __, { parentId }) => {
    under = parentId ? [parentId] : [];
    return {
      status: "moved",
      before: { parentId: null, after: null },
    } as never;
  });
});

describe("a change that makes a page public", () => {
  it("says so after a move, and nothing otherwise", async () => {
    expect(await ask({ intent: "move", parentId: "open" })).toMatchObject({
      message: `„Preise“ verschoben. ${NOW}`,
      publicly: true,
    });
    // It was public already.
    expect(await ask({ intent: "move", parentId: "open" })).toMatchObject({
      message: "„Preise“ verschoben.",
    });
  });

  it("says so when a move is taken back", async () => {
    const back = { intent: "back", movedTo: "", targetId: "t" };
    expect(await ask({ ...back, parentId: "open", files: "" })).toMatchObject({
      message: `„Preise“ liegt wieder an der alten Stelle. ${NOW}`,
      publicly: true,
    });
  });

  it("is confirmed before a page comes back", async () => {
    vi.mocked(publicReturnOf).mockResolvedValue("t");
    vi.mocked(restorePage).mockResolvedValue({
      status: "restored",
      page: { title: "Preise" },
    } as never);
    expect(await ask({ intent: "restore" })).toMatchObject({
      status: "refused",
      publicly: true,
    });
    expect(restorePage).not.toHaveBeenCalled();
    expect(await ask({ intent: "restore", seenPublic: "1" })).toMatchObject({
      message: `„Preise“ ist wiederhergestellt. ${NOW}`,
    });
  });
});

const PREVIEW = {
  status: "ok" as const,
  pages: 1,
  newReaders: [],
  losingReaders: [],
  newHistoryReaders: [],
  losesAccess: false,
  files: {
    moving: [],
    left: [],
    leftHidden: 0,
    copyable: 0,
    isTooMuchToCopy: false,
    folders: {},
    copied: [],
  },
  endingShares: { total: 0, shares: [] },
  publicChange: { ending: 0, hidden: false, opened: true },
  unselectableFields: [],
};
const SHOP = { kind: "project" as const, id: "x", name: "Shop" };

it("asks for a drop that only makes the pages public", async () => {
  vi.mocked(listPageMoveTargets).mockResolvedValue([SHOP]);
  vi.mocked(previewPageMove).mockResolvedValue(PREVIEW);
  expect(await ask({ intent: "drop", targetId: "x" })).toMatchObject({
    status: "preview",
    publicChange: { opened: true },
  });
});

it("asks for a drop that leaves fields behind, and again when they change", async () => {
  const etat = { id: "f", name: "Etat" };
  const publicChange = { ending: 0, hidden: false, opened: false };
  vi.mocked(listPageMoveTargets).mockResolvedValue([SHOP]);
  vi.mocked(previewPageMove).mockResolvedValue({
    ...{ ...PREVIEW, publicChange },
    unselectableFields: [etat],
  });
  const shown = await ask({ intent: "drop", targetId: "x" });
  if (shown.status !== "preview") throw new Error(shown.status);
  expect(shown.unselectableFields).toEqual([etat]);
  const { seen } = shown;
  vi.mocked(previewPageMove).mockResolvedValue({
    ...{ ...PREVIEW, publicChange },
    unselectableFields: [etat, { id: "g", name: "Stand" }],
  });
  expect(await ask({ intent: "relocate", targetId: "x", seen })).toMatchObject({
    status: "preview",
    message: expect.any(String),
  });
  expect(movePageToPlace).not.toHaveBeenCalled();
});

describe("a page that only who manages its place may move there", () => {
  const COPY_ONLY = { status: "copy_only" as const, newReaders: [] };
  beforeEach(() => {
    vi.mocked(listPageMoveTargets).mockResolvedValue([SHOP]);
    vi.mocked(previewPageMove).mockResolvedValue(COPY_ONLY);
  });

  it("is offered as a copy, also when the right ends after the preview", async () => {
    const offer = { status: "copy", newReaders: [] };
    for (const intent of ["preview", "drop", "relocate"]) {
      expect(await ask({ intent, targetId: "x" }), intent).toMatchObject(offer);
    }
    expect(movePageToPlace).not.toHaveBeenCalled();
    vi.mocked(previewPageMove).mockResolvedValue(PREVIEW);
    vi.mocked(movePageToPlace).mockResolvedValue(COPY_ONLY);
    const shown = await ask({ intent: "preview", targetId: "x" });
    if (shown.status !== "preview") throw new Error(shown.status);
    const { seen } = shown;
    expect(
      await ask({ intent: "relocate", targetId: "x", seen }),
    ).toMatchObject(offer);
  });

  it("is copied below the page it was dropped on, without leftovers", async () => {
    const files = [{ id: "f" }];
    vi.mocked(preparePagesCopy).mockResolvedValue({
      status: "prepared",
      files,
    } as never);
    vi.mocked(copyPages).mockResolvedValue({ status: "copied" } as never);
    expect(
      await ask({ intent: "copy", targetId: "x", parentId: "q" }),
    ).toMatchObject({
      status: "done",
      message: "„Preise“ ist nach „Shop“ kopiert.",
      copiedTo: "x",
    });
    const who = { accountId: "a" };
    expect(preparePagesCopy).toHaveBeenCalledWith(who, ["p"], SHOP, "q");
    expect(discardCopies).toHaveBeenCalledWith(who, files);

    vi.mocked(copyPages).mockResolvedValue({ status: "place_forbidden" });
    expect(await ask({ intent: "copy", targetId: "x" })).toMatchObject({
      status: "refused",
    });
    expect(discardCopies).toHaveBeenCalledTimes(2);
  });
});
