import { afterEach, beforeEach, expect, it, vi } from "vitest";

const checkHealth = vi.fn(async () => ({ status: "ok" }));
vi.mock("@/lib/health", () => ({ checkHealth }));
const { GET } = await import("./route");

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("limits an address without the database and leaves the container alone", async () => {
  const ask = (address: string) =>
    GET(
      new Request("http://app.test/api/health", {
        headers: { "x-forwarded-for": address },
      }),
    );
  for (let n = 0; n < 300; n++) {
    expect((await ask("203.0.113.1")).status).toBe(200);
  }
  const refused = await ask("203.0.113.1");
  expect(refused.status).toBe(429);
  expect(refused.headers.get("retry-after")).toBe("1");
  expect(checkHealth).toHaveBeenCalledTimes(300);
  for (const other of ["127.0.0.1", "203.0.113.2"]) {
    expect((await ask(other)).status, other).toBe(200);
  }
});
