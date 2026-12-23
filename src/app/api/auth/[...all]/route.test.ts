import { beforeEach, expect, it, vi } from "vitest";

const handler = vi.fn(async () => Response.json(null));
vi.mock("@/lib/auth/server", () => ({ getAuth: () => ({ handler }) }));
const countSessionCheck = vi.fn();
vi.mock("@/lib/rate-limit/clients", () => ({ countSessionCheck }));
const { GET, POST } = await import("./route");

const request = (path: string) =>
  new Request(`http://app.test/api/auth/${path}`);

beforeEach(() => {
  handler.mockClear();
  countSessionCheck.mockReset().mockResolvedValue(null);
});

it("counts the question for the session, and nothing Better Auth counts itself", async () => {
  for (const path of ["get-session", "get-session/?disableRefresh=true"]) {
    expect((await GET(request(path))).status).toBe(200);
  }
  await POST(request("get-session"));
  expect(countSessionCheck).toHaveBeenCalledTimes(3);
  await GET(request("get-session/x"));
  await POST(request("sign-in/email"));
  expect(countSessionCheck).toHaveBeenCalledTimes(3);
  expect(handler).toHaveBeenCalledTimes(5);
});

it("answers 429 beyond the limit", async () => {
  countSessionCheck.mockResolvedValue({ seconds: 11.2, capacity: 300 });
  const response = await GET(request("get-session"));
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("12");
  expect(handler).not.toHaveBeenCalled();
});
