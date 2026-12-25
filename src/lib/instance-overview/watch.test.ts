import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watch } from "./watch";

beforeEach(() => vi.useFakeTimers({ now: new Date("2027-01-01T00:00:00Z") }));
afterEach(() => vi.useRealTimers());

it("asks once for everybody who looks within ten seconds", async () => {
  const check = vi.fn(async () => "ok");
  const read = watch(check, "late");
  const [first, second] = await Promise.all([read(), read()]);
  expect(first).toEqual({ value: "ok", at: new Date("2027-01-01T00:00:00Z") });
  expect(second).toEqual(first);
  vi.advanceTimersByTime(9_999);
  await read();
  expect(check).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  await read();
  expect(check).toHaveBeenCalledTimes(2);
});

it("lets nobody wait for one that hangs, and does not ask it again meanwhile", async () => {
  let answer: (value: string) => void;
  const check = vi.fn(
    () => new Promise<string>((resolve) => (answer = resolve)),
  );
  const read = watch(check, "late");
  for (let i = 0; i < 3; i++) {
    const waiting = read();
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await waiting).value).toBe("late");
  }
  expect(check).toHaveBeenCalledTimes(1);
  answer!("ok");
  await vi.advanceTimersByTimeAsync(0);
  expect((await read()).value).toBe("ok");
  expect(check).toHaveBeenCalledTimes(1);
});

it("shows the last answer for a minute when the next one is late", async () => {
  const check = vi
    .fn<() => Promise<string>>()
    .mockResolvedValueOnce("ok")
    .mockReturnValue(new Promise(() => {}));
  const read = watch(check, "late");
  const { at } = await read();
  await vi.advanceTimersByTimeAsync(20_000);
  const soon = read();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await soon).toEqual({ value: "ok", at });
  await vi.advanceTimersByTimeAsync(40_000);
  const later = read();
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await later).value).toBe("late");
});

it("keeps an answer longer when it is told to", async () => {
  const check = vi.fn(async () => "refused");
  const read = watch(check, "late", {
    keepMs: (value) => (value === "refused" ? 300_000 : undefined),
  });
  await read();
  vi.advanceTimersByTime(299_999);
  await read();
  expect(check).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  await read();
  expect(check).toHaveBeenCalledTimes(2);
});
