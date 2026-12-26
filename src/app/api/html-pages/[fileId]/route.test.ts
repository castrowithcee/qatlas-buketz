import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StorageNotFoundError } from "@/lib/storage";
import { GET } from "./route";

const { getSessionActor, getDownload } = vi.hoisted(() => ({
  getSessionActor: vi.fn(),
  getDownload: vi.fn(),
}));
vi.mock("@/lib/auth/access", () => ({ getSessionActor }));
vi.mock("@/lib/files", async () => ({
  ...(await vi.importActual<object>("@/lib/files/rules")),
  ...(await vi.importActual<object>("@/lib/files/html")),
  getDownload,
  noteFileOpened: vi.fn(),
}));
vi.stubEnv("PUBLIC_URL", "https://app.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));

const HTML = "<!doctype html><link rel=prerender href=/konto><p>Hallo</p>";
const file = {
  name: "seite.html",
  contentType: "application/octet-stream",
  version: 3,
  size: HTML.length,
  scanStatus: "clean",
  open: async () => Readable.from([Buffer.from(HTML)]),
};
const FRAME = {
  "sec-fetch-dest": "iframe",
  "sec-fetch-site": "same-origin",
};
const ask = (headers: Record<string, string> = FRAME, method = "GET") =>
  GET(new Request("https://app.test/api/html-pages/f", { headers, method }), {
    params: Promise.resolve({ fileId: "f" }),
  });
const found = (more: object = {}) =>
  getDownload.mockResolvedValue({ status: "ok", file: { ...file, ...more } });

beforeEach(() => {
  getSessionActor.mockReset().mockResolvedValue({ accountId: "a" });
  getDownload.mockReset();
  found();
});

describe("an HTML file as a page", () => {
  it("goes to a frame of the app, shut off and without what connects", async () => {
    const response = await ask();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "text/html; charset=utf-8",
    );
    expect(response.headers.get("content-security-policy")).toMatch(
      /^sandbox; default-src 'none';.*frame-ancestors https:\/\/app\.test$/,
    );
    expect(await response.text()).toBe(
      "<!doctype html><basefont rel=prerender href=#/konto><p>Hallo</p>",
    );
    expect(getDownload).toHaveBeenCalledWith({ accountId: "a" }, "f");
  });

  it("is only a download for everybody else, and unchanged there", async () => {
    for (const headers of [
      {},
      { ...FRAME, "sec-fetch-dest": "document" },
      { ...FRAME, "sec-fetch-dest": "object" },
      { ...FRAME, "sec-fetch-site": "cross-site" },
      { ...FRAME, "sec-fetch-site": "same-site" },
      { ...FRAME, "sec-fetch-site": "none" },
    ] as Record<string, string>[]) {
      const response = await ask(headers);
      expect(response.headers.get("content-type")).toBe(
        "application/octet-stream",
      );
      expect(response.headers.get("content-disposition")).toMatch(
        /^attachment;/,
      );
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(await response.text()).toBe(HTML);
    }
    expect((await ask(FRAME, "HEAD")).headers.get("content-type")).toBe(
      "application/octet-stream",
    );
  });

  it("is never made of another file or of one that is not released", async () => {
    for (const more of [
      { name: "logo.svg" },
      { name: "seite.xhtml" },
      { contentType: "image/png" },
      { scanStatus: "pending" },
    ]) {
      found(more);
      expect(
        (await ask()).headers.get("content-disposition"),
        JSON.stringify(more),
      ).toMatch(/^attachment;/);
    }
    getDownload.mockResolvedValue({ status: "blocked", threat: "Eicar" });
    const blocked = await ask();
    expect(blocked.status).toBe(403);
    expect(await blocked.text()).not.toContain("Eicar");
  });

  it("is nothing without a session, the right to see it or its content", async () => {
    getDownload.mockResolvedValue({ status: "not_found" });
    expect((await ask()).status).toBe(404);
    found({ open: () => Promise.reject(new StorageNotFoundError()) });
    expect((await ask()).status).toBe(404);
    getDownload.mockClear();
    getSessionActor.mockResolvedValue(null);
    expect((await ask()).status).toBe(401);
    expect(getDownload).not.toHaveBeenCalled();
  });
});
