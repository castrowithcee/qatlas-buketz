import { beforeEach, expect, it, vi } from "vitest";
import { changePage, getPageView } from "@/lib/pages";
import { renamePageTitleAction } from "./page-title-actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth/access", () => ({ getSessionActor: async () => ({}) }));
vi.mock("@/lib/pages", () => ({ changePage: vi.fn(), getPageView: vi.fn() }));

const id = "00000000-0000-4000-8000-000000000001";
const input = {
  place: { kind: "project" as const, id },
  pageId: id,
  title: "Preisliste",
  base: "Preise",
};
const stored = (title: string, version: number) =>
  vi.mocked(getPageView).mockResolvedValue({ title, version } as never);

beforeEach(() => {
  vi.mocked(changePage).mockReset();
  vi.mocked(changePage).mockResolvedValue({
    status: "changed",
    page: { title: "Preisliste", version: 9 },
  } as never);
});

it("writes on the stored version while the title is the one that was replaced", async () => {
  stored("Preise", 8);
  expect(await renamePageTitleAction(input)).toEqual({
    status: "saved",
    value: "Preisliste",
    version: 9,
  });
  expect(changePage).toHaveBeenCalledWith({}, id, {
    version: 8,
    title: "Preisliste",
  });
});

it("does not overwrite a title that somebody else gave meanwhile", async () => {
  stored("Tarife", 8);
  expect(await renamePageTitleAction(input)).toMatchObject({
    status: "refused",
    current: "Tarife",
  });
  expect(changePage).not.toHaveBeenCalled();
});

it("says so when the change comes between reading and writing", async () => {
  stored("Preise", 8);
  vi.mocked(changePage).mockImplementation(async () => {
    stored("Tarife", 9);
    return { status: "version_conflict" } as never;
  });
  expect(await renamePageTitleAction(input)).toMatchObject({
    status: "refused",
    current: "Tarife",
  });
});
