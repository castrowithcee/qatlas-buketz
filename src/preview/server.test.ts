import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { sealHtmlRun } from "@/lib/files/html-run";
import { StorageNotFoundError } from "@/lib/storage";
import { createPreview } from "./server";

const { getDownload, isAccountOpen, countHtmlRun, log } = vi.hoisted(() => ({
  getDownload: vi.fn(),
  isAccountOpen: vi.fn(),
  countHtmlRun: vi.fn(),
  log: vi.fn(),
}));
vi.mock("@/lib/files/index", async () => ({
  ...(await vi.importActual<object>("@/lib/files/html")),
  ...(await vi.importActual<object>("@/lib/files/html-run")),
  getDownload,
}));
vi.mock("@/lib/auth/account-state", () => ({ isAccountOpen }));
vi.mock("@/lib/rate-limit/clients", () => ({ countHtmlRun }));
vi.mock("@/lib/db", () => ({ withPublicPool: (run: () => unknown) => run() }));
vi.mock("@/lib/log", () => ({ log, errorFields: () => ({ error: "Error" }) }));
vi.stubEnv("PUBLIC_URL", "https://app.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
vi.stubEnv("HTML_PREVIEW_URL", "https://html.example");

const HTML =
  '<!doctype html><link rel="prerender" href="/a"><script>1</script>';
const RUN = { accountId: "a", fileId: "f", version: 3 };
const FRAME = { host: "html.example", "sec-fetch-dest": "iframe" };
const server = createPreview();
const found = (more: object = {}) =>
  getDownload.mockResolvedValue({
    status: "ok",
    file: {
      name: "seite.html",
      contentType: "application/octet-stream",
      version: 3,
      size: HTML.length,
      scanStatus: "clean",
      open: async () => Readable.from([Buffer.from(HTML)]),
      ...more,
    },
  });

const ask = (
  path = `/html/${sealHtmlRun(RUN)}`,
  headers: Record<string, string> = FRAME,
  method = "GET",
) =>
  new Promise<{
    status: number;
    headers: Record<string, unknown>;
    body: string;
  }>((resolve, reject) => {
    request(
      { port: (server.address() as AddressInfo).port, path, headers, method },
      (response) => {
        let body = "";
        response
          .on("data", (chunk) => (body += chunk))
          .on("end", () =>
            resolve({
              status: response.statusCode!,
              headers: response.headers,
              body,
            }),
          );
      },
    )
      .on("error", reject)
      .end();
  });
async function nothing(...request: Parameters<typeof ask>) {
  const answer = await ask(...request);
  const what = JSON.stringify(request);
  expect(answer.status, what).toBe(404);
  expect(answer.body, what).toBe("");
  expect(answer.headers["cache-control"], what).toBe("no-store");
  expect(answer.headers["set-cookie"], what).toBeUndefined();
}

beforeAll(
  () => new Promise<void>((done) => server.listen(0, "127.0.0.1", done)),
);
afterAll(() => void server.close());
beforeEach(() => {
  getDownload.mockReset();
  isAccountOpen.mockReset().mockResolvedValue(true);
  countHtmlRun.mockReset().mockResolvedValue(null);
  log.mockClear();
  found();
});

it("delivers the file of a run as it is, shut off", async () => {
  const { status, headers, body } = await ask();
  expect(status).toBe(200);
  expect(body).toBe(HTML);
  expect(headers).toMatchObject({
    "content-type": "text/html; charset=utf-8",
    "content-length": String(HTML.length),
    "cache-control": "no-store",
  });
  expect(headers["content-security-policy"]).toMatch(
    /^sandbox allow-scripts; default-src 'none';.* frame-ancestors https:\/\/app\.test;/,
  );
  expect(headers["set-cookie"]).toBeUndefined();
  expect(countHtmlRun).toHaveBeenCalledWith("a");
});

it("answers everything else with nothing, without asking the database", async () => {
  const path = `/html/${sealHtmlRun(RUN)}`;
  for (const other of [
    "/",
    "/html/",
    "/anmelden",
    "/api/v1/me",
    "/a/lager",
    "/robots.txt",
    "/_next/static/a.js",
    "/collab/x",
    `/html/${sealHtmlRun(RUN, 0)}`,
    `${path}A`,
    `${path}?a=1`,
    `/x${path}`,
  ]) {
    await nothing(other);
  }
  for (const method of ["HEAD", "POST", "PUT", "DELETE", "OPTIONS"]) {
    await nothing(path, FRAME, method);
  }
  for (const headers of [
    { host: FRAME.host },
    { ...FRAME, "sec-fetch-dest": "document" },
    { ...FRAME, "sec-fetch-dest": "empty" },
    { ...FRAME, "sec-fetch-dest": "script" },
    { ...FRAME, "sec-purpose": "prefetch;prerender" },
    { ...FRAME, purpose: "prefetch" },
    { ...FRAME, host: "app.test" },
    { ...FRAME, host: "127.0.0.1" },
  ] as Record<string, string>[]) {
    await nothing(path, headers);
  }
  expect(isAccountOpen).not.toHaveBeenCalled();
  expect(getDownload).not.toHaveBeenCalled();
  expect(countHtmlRun).not.toHaveBeenCalled();
});

it("delivers nothing once the account or its right is gone, or the file changed", async () => {
  isAccountOpen.mockResolvedValueOnce(false);
  await nothing();
  for (const status of ["not_found", "blocked"]) {
    getDownload.mockResolvedValueOnce({ status });
    await nothing();
  }
  for (const more of [{ version: 4 }, { scanStatus: "pending" }]) {
    found(more);
    await nothing();
  }
});

it("refuses who starts too often, with nothing as well", async () => {
  countHtmlRun.mockResolvedValue({ seconds: 2.4, capacity: 60 });
  const { status, headers, body } = await ask();
  expect([status, headers["retry-after"], body]).toEqual([429, "3", ""]);
  expect(getDownload).not.toHaveBeenCalled();
});

it("says nothing of a failure, and never logs an address", async () => {
  found({ open: () => Promise.reject(new StorageNotFoundError()) });
  await nothing();
  expect(log).not.toHaveBeenCalled();
  getDownload.mockRejectedValue(new Error("database away"));
  const path = `/html/${sealHtmlRun(RUN)}`;
  await nothing(path);
  expect(log).toHaveBeenCalledOnce();
  expect(JSON.stringify(log.mock.calls)).not.toContain("html/");
  expect(JSON.stringify(log.mock.calls)).not.toContain(path.slice(6));
});
