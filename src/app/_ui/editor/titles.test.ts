import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageTitles } from "./titles";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("asks again for titles that did not arrive", async () => {
  const target = { kind: "page" as const, id: "a" };
  const load = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue([{ ...target, title: "Ziel" }]);
  const titles = new PageTitles(load);
  const found = titles.find([target]);
  await vi.advanceTimersByTimeAsync(2_000);
  await found;
  expect(titles.title("page", "a")).toBe("Ziel");
  expect(load).toHaveBeenCalledTimes(2);
});
