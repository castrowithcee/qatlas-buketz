import { beforeEach, expect, it, vi } from "vitest";
import { getSessionActor } from "@/lib/auth/access";
import { hasInstanceTrouble } from "@/lib/instance-overview";
import { GET } from "./route";

vi.mock("@/lib/auth/access", () => ({ getSessionActor: vi.fn() }));
vi.mock("@/lib/instance-overview", () => ({ hasInstanceTrouble: vi.fn() }));

const ask = () => GET(new Request("http://app.test/api/instance-trouble"));
beforeEach(() =>
  vi.mocked(getSessionActor).mockResolvedValue({ accountId: "a" }),
);

it.each([true, false])("answers %s and nothing else", async (trouble) => {
  vi.mocked(hasInstanceTrouble).mockResolvedValue(trouble);
  const response = await ask();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ trouble });
});

it("does not exist without a session or the right, for the same words", async () => {
  vi.mocked(hasInstanceTrouble).mockResolvedValue(null);
  const refused = await ask();
  vi.mocked(getSessionActor).mockResolvedValue(null);
  for (const response of [refused, await ask()]) {
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  }
});
