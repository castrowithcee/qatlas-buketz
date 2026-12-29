import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fetchDocument } from "./fetch";

let paths: string[] = [];
let ca = "";
let port = 0;
let server: ReturnType<typeof createServer>;

beforeAll(async () => {
  const directory = mkdtempSync(join(tmpdir(), "assistants-tls-"));
  const key = join(directory, "key.pem");
  const cert = join(directory, "cert.pem");
  execFileSync(
    "openssl",
    [
      ..."req -x509 -newkey rsa:2048 -nodes -days 1".split(" "),
      ...["-subj", "/CN=localhost"],
      ...["-addext", "subjectAltName=DNS:localhost"],
      ...["-keyout", key, "-out", cert],
    ],
    { stdio: "ignore" },
  );
  ca = readFileSync(cert, "utf8");
  server = createServer(
    { key: readFileSync(key), cert: ca },
    (asked, answer) => {
      paths.push(asked.url!);
      if (asked.url === "/slow") return;
      if (asked.url === "/moved") {
        answer.writeHead(302, { Location: "/document" }).end();
      } else if (asked.url === "/large") {
        answer.end("x".repeat(65 * 1024));
      } else {
        answer.setHeader("Content-Type", "application/json");
        answer.end(JSON.stringify({ accept: asked.headers.accept }));
      }
    },
  );
  rmSync(directory, { recursive: true });
  await new Promise<void>((done) => server.listen(0, done));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  paths = [];
});

const allows = (address: string) => /^(?:127\.|::1$)/.test(address);
const get = (path: string, init?: RequestInit) =>
  fetchDocument(`https://localhost:${port}${path}`, init, { allows, ca });

it("gets a document and hands a redirect back", async () => {
  const answer = await get("/document", {
    headers: { Accept: "application/json" },
  });
  expect(answer.status).toBe(200);
  expect(answer.headers.get("content-type")).toBe("application/json");
  expect(await answer.json()).toEqual({ accept: "application/json" });
  expect((await get("/moved")).status).toBe(302);
  expect(paths).toEqual(["/document", "/moved"]);
});

it("gives up on what is too large or takes too long", async () => {
  await expect(get("/large")).rejects.toThrow("too large");
  await expect(
    get("/slow", { signal: AbortSignal.timeout(100) }),
  ).rejects.toThrow();
});

it("trusts nobody without a certificate, whatever the environment says", async () => {
  vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
  await expect(
    fetchDocument(`https://localhost:${port}/`, {}, { allows }),
  ).rejects.toThrow(/certificate/);
  vi.unstubAllEnvs();
  expect(paths).toEqual([]);
});

it("connects to the public internet alone", async () => {
  const own = Object.values(networkInterfaces())
    .flatMap((all) => all ?? [])
    .map(({ address, family }) =>
      family === "IPv6" ? `[${address}]` : address,
    )
    .filter((address) => !address.includes("%"));
  for (const host of [
    ...["localhost", "127.0.0.1", "[::1]", "[::ffff:127.0.0.1]", "0.0.0.0"],
    ...["10.0.0.1", "192.168.0.1", "169.254.169.254", "2130706433"],
    ...own,
  ]) {
    await expect(
      fetchDocument(`https://${host}:${port}/`, {}, { ca }),
      host,
    ).rejects.toThrow();
  }
  await expect(
    fetchDocument(`http://localhost:${port}/`, {}, { allows }),
  ).rejects.toThrow("No allowed address");
  expect(paths).toEqual([]);
});
