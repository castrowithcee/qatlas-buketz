import { beforeEach, expect, it, vi } from "vitest";
import { checkPageReview, getPageReview, setPageReview } from "@/lib/pages";
import {
  checkPageReviewAction,
  setPageReviewAction,
} from "./page-review-actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth/access", () => ({
  getSessionActor: async () => ({ accountId: "a" }),
}));
vi.mock("@/lib/pages", () => ({
  REVIEW_DAYS: [7, 14, 30, 90],
  getPageReview: vi.fn(),
  setPageReview: vi.fn(),
  checkPageReview: vi.fn(),
}));

const pageId = "018f0000-0000-7000-8000-000000000001";
const review = {
  version: 4,
  days: 30 as const,
  dueOn: "2027-03-01",
  isDue: false,
  responsible: { id: "a", name: "Ada", hasAccess: true },
};

beforeEach(() => {
  vi.mocked(getPageReview).mockResolvedValue(review);
  vi.mocked(setPageReview).mockReset();
  vi.mocked(checkPageReview).mockReset();
});

it("changes what the person saw with the version that holds now", async () => {
  vi.mocked(setPageReview).mockResolvedValue({ status: "changed", review });
  const answer = await setPageReviewAction({
    pageId,
    base: { dueOn: "2027-03-01", days: 30, responsibleId: "a" },
    change: { days: 7 },
  });
  expect(answer.status).toBe("done");
  expect(setPageReview).toHaveBeenCalledWith({ accountId: "a" }, pageId, {
    version: 4,
    days: 7,
  });
});

it("leaves what somebody else changed meanwhile", async () => {
  const answer = await checkPageReviewAction({
    pageId,
    base: { dueOn: "2027-01-01" },
  });
  expect(answer).toMatchObject({ status: "refused" });
  expect(checkPageReview).not.toHaveBeenCalled();
});

it("says why it is refused", async () => {
  vi.mocked(checkPageReview).mockResolvedValue({ status: "locked" });
  expect(
    await checkPageReviewAction({ pageId, base: { dueOn: "2027-03-01" } }),
  ).toEqual({
    status: "refused",
    message: "Diese Seite ist gesperrt. Nichts wurde geändert.",
  });
});
