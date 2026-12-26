import { beforeEach, expect, it, vi } from "vitest";
import * as route from "./route";

const { getSessionActor, startHtmlRun } = vi.hoisted(() => ({
  getSessionActor: vi.fn(),
  startHtmlRun: vi.fn(),
}));
vi.mock("@/lib/auth/access", () => ({ getSessionActor }));
vi.mock("@/lib/files", () => ({ startHtmlRun }));

const URL_OF_RUN = "https://html.example/html/x";
const ask = (site: string | null = "same-origin") =>
  route.POST(
    new Request("https://app.test/api/html-runs/f", {
      method: "POST",
      headers: site ? { "sec-fetch-site": site } : {},
    }),
    { params: Promise.resolve({ fileId: "f" }) },
  );

beforeEach(() => {
  getSessionActor.mockReset().mockResolvedValue({ accountId: "a" });
  startHtmlRun.mockReset().mockResolvedValue(URL_OF_RUN);
});

it("gives a page of the app the address of a run", async () => {
  const response = await ask();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({ url: URL_OF_RUN });
  expect(startHtmlRun).toHaveBeenCalledWith({ accountId: "a" }, "f");
});

it("gives nobody else one, and nothing by a mere address", async () => {
  for (const site of [null, "cross-site", "same-site", "none"]) {
    expect((await ask(site)).status).toBe(403);
  }
  getSessionActor.mockResolvedValue(null);
  expect((await ask()).status).toBe(401);
  expect(startHtmlRun).not.toHaveBeenCalled();
  expect(route).not.toHaveProperty("GET");
  getSessionActor.mockResolvedValue({ accountId: "a" });
  startHtmlRun.mockResolvedValue(null);
  expect((await ask()).status).toBe(404);
});
