// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { PageReview } from "@/lib/pages/review-rules";
import { PageReviewProperty } from "./page-review";
import {
  checkPageReviewAction,
  setPageReviewAction,
} from "./page-review-actions";

vi.mock("./page-review-actions", () => ({
  setPageReviewAction: vi.fn(),
  checkPageReviewAction: vi.fn(),
}));

const review: PageReview = {
  version: 1,
  days: 90,
  dueOn: "2027-03-01",
  isDue: false,
  responsible: { id: "a", name: "Ada", hasAccess: true },
};
const base = { days: 90, dueOn: "2027-03-01", responsibleId: "a" };
const state = { isOpen: false, onOpen: () => {}, onClose: () => {} };
const shown = (more: Partial<Parameters<typeof PageReviewProperty>[0]> = {}) =>
  render(
    <PageReviewProperty
      accountId="a"
      placeId="r"
      pageId="page"
      review={review}
      state={state}
      {...more}
    />,
  );
const item = (name: string) =>
  screen.getByRole("menuitem", { name, hidden: true });
const click = (name: string) =>
  act(async () => void fireEvent.click(item(name)));

beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  const done = async () => ({ status: "done" as const, review });
  vi.mocked(setPageReviewAction).mockReset().mockImplementation(done);
  vi.mocked(checkPageReviewAction).mockReset().mockImplementation(done);
});
afterEach(cleanup);

it("shows nothing for a page that nobody is to check", () => {
  shown({ review: null });
  expect(document.querySelector("[data-property]")).toBeNull();
});

it("shows readers the day and the person without anything to change", () => {
  shown({ state: undefined, review: { ...review, isDue: true } });
  expect(screen.getByText(/Fällig seit/)).toBeTruthy();
  expect(screen.getByText("Ada")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

it("says that the responsible person has no access any more", () => {
  const responsible = { id: "a", name: "Ada", hasAccess: false };
  shown({ state: undefined, review: { ...review, responsible } });
  expect(screen.getByText(/Hat keinen Zugriff mehr/)).toBeTruthy();
});

it("checks, sets a period and ends it from the menu", async () => {
  shown();
  await click("Jetzt geprüft, in 90 Tagen wieder");
  expect(checkPageReviewAction).toHaveBeenCalledWith({
    pageId: "page",
    base,
    dueOn: undefined,
  });
  await click("14 Tagen");
  await click("Nie");
  expect(vi.mocked(setPageReviewAction).mock.calls.map(([x]) => x)).toEqual([
    { pageId: "page", base, change: { days: 14 } },
    { pageId: "page", base, change: { dueOn: null } },
  ]);
});

it("says why a change was not taken", async () => {
  vi.mocked(setPageReviewAction).mockResolvedValue({
    status: "refused",
    message: "Diese Seite ist gesperrt.",
  });
  shown();
  await click("7 Tagen");
  expect(screen.getByText("Diese Seite ist gesperrt.")).toBeTruthy();
});
