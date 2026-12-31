import { beforeEach, expect, it, vi } from "vitest";

const query = vi.fn();
const client = { query: vi.fn() };
vi.mock("@/lib/db", () => ({
  query,
  withTransaction: (run: (c: typeof client) => unknown) => run(client),
}));
let left = 5;
const consumeLimits = vi.fn(async ([{ cost }]: [{ cost: number }]) => {
  const allowed = left >= cost;
  if (allowed) left -= cost;
  return { allowed, available: [left] };
});
vi.mock("@/lib/rate-limit/counting", async (original) => ({
  ...(await original<typeof import("@/lib/rate-limit/counting")>()),
  consumeLimits,
}));
vi.stubEnv("PUBLIC_URL", "http://qatlas-one.test");
vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(40));
const { mailChangedPassword } = await import("./password-mail");

const deliver = vi.fn();
const mail = (more = {}) =>
  mailChangedPassword({ accountId: "anna", ...more }, deliver);

beforeEach(() => {
  left = 5;
  vi.clearAllMocks();
  deliver.mockResolvedValue(undefined);
  query.mockResolvedValue({ rows: [{ email: "anna@example.org" }] });
});

it("mails five times an hour and puts the next one off instead of losing it", async () => {
  for (let n = 0; n < 5; n++) await mail();
  expect(deliver).toHaveBeenCalledTimes(5);
  expect(deliver).toHaveBeenCalledWith({
    to: "anna@example.org",
    subject: "Qatlas One: Dein Passwort wurde geändert",
    text: expect.stringContaining("http://qatlas-one.test/passwort-vergessen"),
  });
  expect(client.query).not.toHaveBeenCalled();

  await mail();
  expect(deliver).toHaveBeenCalledTimes(5);
  expect(client.query).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("INSERT INTO job"),
    [
      "accounts.password-mail",
      "anna",
      '{"accountId":"anna"}',
      "720 seconds",
      "720 seconds",
    ],
  );
});

it("tells whether the tokens of the account were revoked", async () => {
  const text = () => deliver.mock.lastCall![0].text;
  // As a job from before the update says it.
  for (const payload of [{}, { tokensRevoked: false }]) {
    await mail(payload);
    expect(text()).toContain("Deine API-Tokens gelten weiter.");
    expect(text()).not.toContain("widerrufen.");
  }
  await mail({ tokensRevoked: true });
  expect(text()).toContain("Dabei wurden alle API-Tokens widerrufen.");
  expect(text()).not.toContain("gelten weiter");
});

it("is tried again and not counted when the mail server fails", async () => {
  deliver.mockRejectedValueOnce(new Error("gone"));
  await expect(mail()).rejects.toThrow("gone");
  expect(left).toBe(5);
});

it("tells nobody when the account is gone", async () => {
  query.mockResolvedValue({ rows: [] });
  await mail();
  expect(deliver).not.toHaveBeenCalled();
  expect(consumeLimits).not.toHaveBeenCalled();
});
