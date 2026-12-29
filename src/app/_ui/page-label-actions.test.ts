import { beforeEach, expect, it, vi } from "vitest";
import { changePage, getPageView } from "@/lib/pages";
import { savePageLabelsAction } from "./page-label-actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth/access", () => ({ getSessionActor: async () => ({}) }));
vi.mock("@/lib/pages", () => ({ changePage: vi.fn(), getPageView: vi.fn() }));

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const save = (labels: string[], base: string[]) =>
  savePageLabelsAction({
    place: { kind: "project", id: id(9) },
    pageId: id(9),
    labels,
    base,
  });
/** In the order of the catalog, which is another one than that of the ids. */
const stored = (labels: string[]) =>
  vi.mocked(getPageView).mockResolvedValue({
    labels: labels.map((id) => ({ id })),
    version: 8,
  } as never);

beforeEach(() => {
  vi.mocked(changePage).mockReset();
  vi.mocked(changePage).mockImplementation(
    async (_, __, { labels }) =>
      ({ status: "changed", page: { labels, version: 9 } }) as never,
  );
});

it("replaces the labels that were seen, whatever their order", async () => {
  stored([id(2), id(1)]);
  expect(await save([id(3), id(1)], [id(1), id(2)])).toEqual({
    status: "saved",
    value: [id(1), id(3)],
    version: 9,
  });
  expect(changePage).toHaveBeenCalledWith({}, id(9), {
    version: 8,
    labels: [id(1), id(3)],
  });
});

it("does not take away what somebody else has set meanwhile", async () => {
  stored([id(2)]);
  expect(await save([id(3)], [])).toMatchObject({
    status: "refused",
    current: [id(2)],
  });
  expect(changePage).not.toHaveBeenCalled();
});

it("says so when the page is locked", async () => {
  stored([]);
  vi.mocked(changePage).mockResolvedValue({ status: "locked" } as never);
  expect(await save([id(3)], [])).toMatchObject({
    status: "refused",
    message: expect.stringContaining("gesperrt"),
  });
});
