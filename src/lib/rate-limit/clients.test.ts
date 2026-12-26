import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Counter } from "./counting";
import { DEFAULT_LIMIT_VALUES } from "./values";

const consumeLimits = vi.fn();
const limitValues = vi.fn();
vi.mock("./counting", async (original) => ({
  ...(await original<typeof import("./counting")>()),
  consumeLimits,
  limitValues,
}));
const signedSessionHash = vi.fn();
vi.mock("@/lib/auth/session-cookie", () => ({ signedSessionHash }));
const log = vi.fn();
vi.mock("@/lib/log", () => ({ log, errorFields: () => ({}) }));

const {
  countAddress,
  countAppRequest,
  countGuestRequest,
  countHtmlRun,
  countPublicAppData,
  countPublicAppView,
  countPublicRequest,
  countSessionCheck,
  guestConnectLimit,
} = await import("./clients");

const counted = () =>
  consumeLimits.mock.calls.map(([[counter]]) => {
    const { key, capacity } = counter as Counter;
    return [key, capacity];
  });
const from = (address?: string) =>
  new Headers(address ? { "x-forwarded-for": address } : {});

beforeEach(() => {
  vi.useFakeTimers();
  consumeLimits.mockReset().mockResolvedValue({ allowed: true });
  limitValues.mockReset().mockResolvedValue(DEFAULT_LIMIT_VALUES);
  signedSessionHash.mockReset().mockReturnValue(null);
  log.mockClear();
});
afterEach(() => void vi.useRealTimers());

it("counts accounts, sessions and addresses apart", async () => {
  await countAppRequest("anna");
  await countHtmlRun("anna");
  await countAddress(from("203.0.113.1"));
  await countAddress(from("203.0.113.1, 203.0.113.2"));
  await countPublicRequest(from("203.0.113.1"));
  await countPublicAppView(from("203.0.113.1"));
  await countPublicAppView(from());
  await countPublicAppData(from("203.0.113.1"));
  await countGuestRequest(from("203.0.113.1"));
  await countGuestRequest(from());
  await countSessionCheck(from("203.0.113.1"));
  signedSessionHash.mockReturnValue("hash");
  await countSessionCheck(from("203.0.113.1"));
  expect(counted()).toEqual([
    ["app:anna:requests", DEFAULT_LIMIT_VALUES.appRequests],
    ["html-run:anna:requests", 60],
    ["address:203.0.113.1:requests", 600],
    ["address:no-trusted-ip:requests", 3000],
    ["public:address:203.0.113.1:requests", 600],
    ["public-app:address:203.0.113.1:requests", 300],
    ["public-app:address:no-trusted-ip:requests", 1500],
    ["public-app-data:address:203.0.113.1:requests", 6000],
    ["guest:address:203.0.113.1:requests", 1200],
    ["guest:address:no-trusted-ip:requests", 6000],
    ["address:203.0.113.1:requests", 600],
    ["session:hash:checks", 300],
  ]);
  // Not even who is signed in has places of its own there.
  expect(guestConnectLimit(from("203.0.113.1"))).toEqual({
    key: "guest:address:203.0.113.1:requests",
    capacity: 300,
  });
});

it("refuses without the database until enough fits again", async () => {
  consumeLimits.mockResolvedValue({ allowed: false, available: [0] });
  const ask = () => countAddress(from("203.0.113.3"));
  expect(await ask()).toEqual({ seconds: 6, capacity: 600 });
  vi.advanceTimersByTime(2_000);
  expect(await ask()).toEqual({ seconds: 4, capacity: 600 });
  expect(consumeLimits).toHaveBeenCalledOnce();
  consumeLimits.mockResolvedValue({ allowed: true });
  expect(await countAddress(from("203.0.113.4"))).toBeNull();
  vi.advanceTimersByTime(4_000);
  expect(await ask()).toBeNull();
});

it("refuses nobody because of a database that fails or is silent", async () => {
  consumeLimits.mockRejectedValueOnce(new Error());
  expect(await countAddress(from("203.0.113.5"))).toBeNull();
  limitValues.mockRejectedValueOnce(new Error());
  expect(await countAppRequest("anna")).toBeNull();
  consumeLimits.mockReturnValueOnce(new Promise(() => {}));
  const silent = countAddress(from("203.0.113.5"));
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await silent).toBeNull();
  expect(log).toHaveBeenCalledTimes(3);
});

it("answers the container itself without the database", async () => {
  for (let n = 0; n < 600; n++) {
    expect(await countAddress(from("::ffff:127.0.0.1"))).toBeNull();
  }
  expect(await countAddress(from("127.0.0.1"))).not.toBeNull();
  expect(consumeLimits).not.toHaveBeenCalled();
});
