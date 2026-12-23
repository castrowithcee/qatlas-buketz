import { beforeEach, expect, it, vi } from "vitest";

const consumeLimits = vi.fn();
vi.mock("@/lib/rate-limit/counting", async (original) => ({
  ...(await original<typeof import("@/lib/rate-limit/counting")>()),
  consumeLimits,
}));
vi.mock("@/lib/log", () => ({ log: vi.fn(), errorFields: () => ({}) }));
vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(40));
const { withInvitationMail } = await import("./limit");

const taken = () =>
  consumeLimits.mock.calls.map(([[{ key, capacity, cost }]]) => [
    key,
    capacity,
    cost,
  ]);
beforeEach(() => {
  consumeLimits.mockReset().mockResolvedValue({ allowed: true, available: [] });
});

it("counts per workspace, and only what was mailed", async () => {
  const invite = vi.fn(async () => "sent");
  const run = (id: string | null, isMailed: boolean) =>
    withInvitationMail(id, invite, () => isMailed);
  expect(await run("AB", true)).toBe("sent");
  expect(taken()).toEqual([["invitation-mails:ab", 200, 1]]);
  await run(null, false);
  expect(taken().slice(1)).toEqual([
    ["invitation-mails:instance", 200, 1],
    ["invitation-mails:instance", 200, -1],
  ]);
  consumeLimits.mockClear();
  invite.mockRejectedValueOnce(new Error("gone"));
  await expect(run("ab", true)).rejects.toThrow("gone");
  expect(taken().map(([, , cost]) => cost)).toEqual([1, -1]);
});

it("invites nobody beyond the limit and tells how long to wait", async () => {
  consumeLimits.mockResolvedValue({ allowed: false, available: [0] });
  const invite = vi.fn();
  expect(await withInvitationMail("ab", invite, () => true)).toEqual({
    status: "limited",
    retryAfter: 18,
  });
  expect(invite).not.toHaveBeenCalled();
});
