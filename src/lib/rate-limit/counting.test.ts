import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const query = vi.fn();
vi.mock("@/lib/db", () => ({ query }));
const getInstanceSetting = vi.fn();
vi.mock("@/lib/instance-settings", () => ({ getInstanceSetting }));
const log = vi.fn();
vi.mock("@/lib/log", () => ({ log, errorFields: () => ({}) }));

const { consumeLimits, limitValues, secondsUntil } = await import("./counting");

const counter = { key: "c", capacity: 60, windowSeconds: 60, cost: 2 };
const place = { key: "p", capacity: 3 };
const answers = (allowed: boolean, available: number[], taken: number[]) =>
  query.mockResolvedValueOnce({ rows: [{ allowed, available, taken }] });
const statements = () => query.mock.calls.map(([text]) => String(text));

// One clock for all tests, because the timer of the module lives on between them.
beforeAll(() => void vi.useFakeTimers());
afterAll(() => void vi.useRealTimers());
beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue({ rows: [] });
  log.mockClear();
});

describe("consumeLimits", () => {
  it("counts everything in one statement", async () => {
    answers(true, [58], []);
    const consumed = await consumeLimits([counter]);
    expect(consumed).toMatchObject({
      allowed: true,
      available: [58],
      free: [],
    });
    expect(query.mock.calls[0]![1]).toEqual([
      ["c"],
      [60],
      [60],
      [2],
      null,
      [],
      [],
      30,
    ]);
    await consumed.release();
    expect(query).toHaveBeenCalledOnce();
  });

  it("gives a place back once, and none that it did not get", async () => {
    answers(true, [58], [1]);
    const got = await consumeLimits([counter], [place]);
    expect(got.free).toEqual([1]);
    await got.release();
    await got.release();
    expect(
      statements().filter((text) => text.startsWith("DELETE")),
    ).toHaveLength(1);
    query.mockClear();
    answers(false, [60], [3]);
    const refused = await consumeLimits([counter], [place]);
    expect(refused).toMatchObject({ allowed: false, free: [0] });
    await refused.release();
    expect(query).toHaveBeenCalledOnce();
  });

  it("does not fail an answer because a place cannot be given back", async () => {
    answers(true, [58], [0]);
    const { release } = await consumeLimits([counter], [place]);
    query.mockRejectedValueOnce(new Error("gone"));
    await release();
    expect(log).toHaveBeenCalledOnce();
  });

  it("extends the place of a long request, but not for ever", async () => {
    // Whatever the tests before have left behind.
    await vi.advanceTimersByTimeAsync(20_000);
    answers(true, [58], [0]);
    const { release } = await consumeLimits([counter], [place]);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(
      statements().filter((text) => text.startsWith("UPDATE")),
    ).toHaveLength(2);
    await release();
    query.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(query).not.toHaveBeenCalled();

    answers(true, [58], [0]);
    await consumeLimits([counter], [place]);
    await vi.advanceTimersByTimeAsync(700_000);
    query.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(query).not.toHaveBeenCalled();
  });
});

describe("secondsUntil", () => {
  it("waits for the missing part, at most for a full counter", () => {
    expect(secondsUntil(counter, 0.5, 2)).toBe(1.5);
    expect(secondsUntil(counter, 5, 2)).toBe(0);
    expect(secondsUntil(counter, 0, 1000)).toBe(60);
  });
});

describe("limitValues", () => {
  it("reads the setting every few seconds and again after a failure", async () => {
    getInstanceSetting.mockRejectedValueOnce(new Error("gone"));
    await expect(limitValues()).rejects.toThrow("gone");
    getInstanceSetting.mockResolvedValue({ requests: 1 });
    expect(await Promise.all([limitValues(), limitValues()])).toEqual([
      { requests: 1 },
      { requests: 1 },
    ]);
    expect(getInstanceSetting).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(6_000);
    await limitValues();
    expect(getInstanceSetting).toHaveBeenCalledTimes(3);
  });
});
