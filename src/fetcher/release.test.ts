import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_OPTIONS, type PreviewOptions } from "./preview";
import { fetchRelease } from "./release";
import { USER_AGENT } from "./request";
import { createFetcherServer } from "./server";

let requests: {
  method?: string;
  path?: string;
  headers: IncomingHttpHeaders;
}[];
let answer: { status: number; body: string; location?: string };
const release = JSON.stringify({ tag_name: "v1.4.0", body: "- News" });

const site = createServer((request, response) => {
  const { method, url: path, headers } = request;
  requests.push({ method, path, headers });
  response.writeHead(
    answer.status,
    answer.location ? { Location: answer.location } : {},
  );
  response.end(answer.body);
});
let port: number;
let asked: { host?: string; port?: number };
let options: PreviewOptions;

beforeAll(async () => {
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  port = (site.address() as AddressInfo).port;
  options = {
    ...DEFAULT_OPTIONS,
    totalTimeoutMs: 500,
    resolve: async (host) => {
      asked.host = host;
      return ["93.184.216.34"];
    },
    // Every address leads to the local site.
    dial: (_address, to) => {
      asked.port = to;
      const socket = connect({ host: "127.0.0.1", port });
      Object.defineProperty(socket, "remoteAddress", {
        get: () => "93.184.216.34",
      });
      return socket;
    },
  };
});
afterAll(() => {
  site.closeAllConnections();
  site.close();
});
beforeEach(() => {
  requests = [];
  asked = {};
  answer = { status: 200, body: release };
});

const local = () => fetchRelease(options, "http://api.github.test/latest");

describe("fetching the newest release", () => {
  it("goes to the fixed address of GitHub", async () => {
    // The local site speaks no TLS, so the handshake fails after the address was chosen.
    expect((await fetchRelease(options)).status).toBe("unavailable");
    expect(asked).toEqual({ host: "api.github.com", port: 443 });
  });

  it("sends nothing but the address, Accept and a neutral User-Agent", async () => {
    expect(await local()).toEqual({
      status: "ok",
      tag: "v1.4.0",
      body: "- News",
    });
    expect(requests).toEqual([
      {
        method: "GET",
        path: "/latest",
        headers: {
          host: "api.github.test",
          "user-agent": USER_AGENT,
          accept: "application/vnd.github+json",
          connection: "close",
        },
      },
    ]);
    expect(USER_AGENT).not.toMatch(/qatlas-one/i);
  });

  it.each([
    ["404", { status: 404, body: "{}" }, "http-error"],
    ["403", { status: 403, body: "{}" }, "http-error"],
    ["HTML", { status: 200, body: "<html></html>" }, "bad-response"],
    ["no tag", { status: 200, body: '{"body":"x"}' }, "bad-response"],
    ["null", { status: 200, body: "null" }, "bad-response"],
    [
      "too large",
      { status: 200, body: " ".repeat(1024 * 1024) + release },
      "bad-response",
    ],
  ])("has nothing to tell after %s", async (_name, given, reason) => {
    answer = given;
    expect(await local()).toEqual({ status: "unavailable", reason });
    expect(requests).toHaveLength(1);
  });

  it("gives up in time", async () => {
    expect(
      await fetchRelease(
        { ...options, resolve: () => new Promise(() => {}) },
        "http://api.github.test/latest",
      ),
    ).toEqual({ status: "unavailable", reason: "timeout" });
  });

  it("takes no address at the endpoint", async () => {
    const server = createFetcherServer(options);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const other = "http://evil.test/";
    expect((await fetch(`${base}/release?url=${other}`)).status).toBe(404);
    expect(
      (await fetch(`${base}/release`, { method: "POST", body: other })).status,
    ).toBe(404);
    expect(asked).toEqual({});
    await fetch(`${base}/release`);
    expect(asked.host).toBe("api.github.com");
    server.closeAllConnections();
    server.close();
  });
});

describe("redirects of the fixed address", () => {
  const trusted = getCACertificates("default");
  let dialled: number[];
  let paths: string[];
  let location: string;
  let tls: ReturnType<typeof createTlsServer>;
  let github: PreviewOptions;

  beforeAll(async () => {
    const directory = mkdtempSync(join(tmpdir(), "fetcher-release-"));
    const key = join(directory, "key.pem");
    const cert = join(directory, "cert.pem");
    execFileSync(
      "openssl",
      [
        ..."req -x509 -newkey rsa:2048 -nodes -days 1".split(" "),
        ...["-subj", "/CN=api.github.com"],
        ...[
          "-addext",
          "subjectAltName=DNS:api.github.com,DNS:elsewhere.test,DNS:api.github.com.elsewhere.test",
        ],
        ...["-keyout", key, "-out", cert],
      ],
      { stdio: "ignore" },
    );
    const pem = readFileSync(cert, "utf8");
    tls = createTlsServer(
      { key: readFileSync(key), cert: pem },
      (request, response) => {
        paths.push(`${request.headers.host}${request.url}`);
        if (request.url === "/moved") return response.end(release);
        response.writeHead(301, { Location: location });
        response.end();
      },
    );
    rmSync(directory, { recursive: true });
    setDefaultCACertificates([pem]);
    await new Promise<void>((resolve) => tls.listen(0, "127.0.0.1", resolve));
    const tlsPort = (tls.address() as AddressInfo).port;
    github = {
      ...options,
      totalTimeoutMs: 2_000,
      dial: (_address, to) => {
        dialled.push(to);
        // Plain http reaches a site that would answer, so only the check can refuse it.
        const socket = connect({
          host: "127.0.0.1",
          port: to === 80 ? port : tlsPort,
        });
        Object.defineProperty(socket, "remoteAddress", {
          get: () => "93.184.216.34",
        });
        return socket;
      },
    };
  });
  afterAll(() => {
    setDefaultCACertificates(trusted);
    tls.closeAllConnections();
    tls.close();
  });
  beforeEach(() => {
    dialled = [];
    paths = [];
  });

  it.each(["https://api.github.com/moved", "/moved"])(
    "follows one to %s",
    async (to) => {
      location = to;
      expect(await fetchRelease(github)).toMatchObject({
        status: "ok",
        tag: "v1.4.0",
      });
      expect(paths).toEqual([
        "api.github.com/repos/castrowithcee/qatlas-one/releases/latest",
        "api.github.com/moved",
      ]);
    },
  );

  it.each([
    "https://elsewhere.test/moved",
    "https://api.github.com.elsewhere.test/moved",
    "//elsewhere.test/moved",
    "http://api.github.com/moved",
    "https://api.github.com:80/moved",
    "https://127.0.0.1/moved",
    "https://10.0.0.1/moved",
  ])("refuses one to %s without connecting", async (to) => {
    location = to;
    expect(await fetchRelease(github)).toEqual({
      status: "unavailable",
      reason: "blocked-address",
    });
    expect(dialled).toEqual([443]);
    expect(requests).toEqual([]);
  });

  it("gives up on a loop", async () => {
    location = "/loop";
    expect(await fetchRelease(github)).toEqual({
      status: "unavailable",
      reason: "too-many-redirects",
    });
    expect(paths).toHaveLength(DEFAULT_OPTIONS.maxRedirects + 1);
  });
});
