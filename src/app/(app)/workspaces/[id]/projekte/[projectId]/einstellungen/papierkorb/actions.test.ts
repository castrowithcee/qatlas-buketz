import { beforeEach, expect, it, vi } from "vitest";
import { getSessionActor } from "@/lib/auth/access";
import { getTrashedPage, publicReturnOf, restorePage } from "@/lib/pages";
import { restorePageAction } from "./actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth/access", () => ({ getSessionActor: vi.fn() }));
vi.mock("@/lib/files", () => ({}));
vi.mock("@/lib/pages", () => ({
  getTrashedPage: vi.fn(),
  publicReturnOf: vi.fn(),
  restorePage: vi.fn(),
}));
vi.mock("@/lib/tasks", () => ({}));
vi.mock("../../aufgaben/data", () => ({}));
vi.mock("./trash-data", () => ({}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getSessionActor).mockResolvedValue({ accountId: "a" });
  vi.mocked(getTrashedPage).mockResolvedValue({ title: "Preise" } as never);
  vi.mocked(publicReturnOf).mockResolvedValue("p");
  vi.mocked(restorePage).mockResolvedValue({
    status: "restored",
    page: { title: "Preise" },
  } as never);
});

it("wants the second try before a page comes back to a public place", async () => {
  const form = new FormData();
  form.set("projectId", "p");
  form.set("pageId", "s");
  form.set("version", "1");
  expect(await restorePageAction(null, form)).toMatchObject({
    status: "refused",
    publicly: true,
  });
  expect(restorePage).not.toHaveBeenCalled();
  form.set("seenPublic", "1");
  expect(await restorePageAction(null, form)).toMatchObject({
    status: "restored",
  });
});
