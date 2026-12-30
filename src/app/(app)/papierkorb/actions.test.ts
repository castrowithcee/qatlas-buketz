import { beforeEach, expect, it, vi } from "vitest";
import {
  previewPageRestoration,
  publicReturnOf,
  restorePage,
} from "@/lib/pages";
import { listRestoreTargets } from "@/lib/search";
import { restoreAction } from "./actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/lib/files", () => ({}));
vi.mock("@/lib/pages", () => ({
  previewPageRestoration: vi.fn(),
  publicReturnOf: vi.fn(),
  restorePage: vi.fn(),
}));
vi.mock("@/lib/pages/collab", () => ({
  ConversionError: class extends Error {},
}));
vi.mock("@/lib/places", () => ({}));
vi.mock("@/app/_ui/base-trash-actions", () => ({}));
vi.mock("@/lib/search", () => ({ listRestoreTargets: vi.fn() }));
vi.mock("@/lib/tasks", () => ({}));
vi.mock("../own-workspaces", () => ({
  currentActor: async () => ({ accountId: "a" }),
}));
vi.mock("../suche/data", () => ({ loadHits: vi.fn() }));

const id = "0197a000-0000-7000-8000-000000000001";
const input = { kind: "page" as const, id, workspaceId: id, version: 1 };

beforeEach(() => vi.resetAllMocks());

it("shows the preview before a page comes back to a public place", async () => {
  vi.mocked(publicReturnOf).mockResolvedValue(id);
  vi.mocked(listRestoreTargets).mockResolvedValue([
    { id, kind: "teamspace", name: "Hilfe" } as never,
  ]);
  vi.mocked(previewPageRestoration).mockResolvedValue({
    status: "ok",
    pages: 1,
    newReaders: [],
    losingReaders: [],
    newHistoryReaders: [],
    files: {
      moving: [],
      left: [],
      leftHidden: 0,
      copyable: 0,
      isTooMuchToCopy: false,
    },
    endingShares: { total: 0, shares: [] },
    publicChange: { ending: 0, hidden: false, opened: true },
    unselectableFields: [{ id, name: "Etat" }],
  } as never);
  expect(await restoreAction(input)).toMatchObject({
    status: "preview",
    publicChange: { opened: true },
    unselectableFields: [{ id, name: "Etat" }],
  });
  expect(restorePage).not.toHaveBeenCalled();
});
