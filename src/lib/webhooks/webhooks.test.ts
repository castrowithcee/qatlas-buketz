import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  guardedLookup,
  isAllowedAddress,
  readAllowedNetworks,
} from "./address";
import { normalizeEvents, normalizeWebhookUrl, retryDelay } from "./rules";
import { send } from "./send";
import {
  createWebhookSecret,
  decryptWebhookSecret,
  encryptWebhookSecret,
  signatureHeaders,
} from "./signature";

const none = readAllowedNetworks({});
const loopback = readAllowedNetworks({
  WEBHOOK_ALLOWED_NETWORKS: "127.0.0.0/8, fd00::/8",
});

describe("the addresses a webhook may reach", () => {
  it("are public ones only", () => {
    for (const address of ["1.1.1.1", "172.32.0.1", "2606:4700:4700::1111"]) {
      expect(isAllowedAddress(address, none), address).toBe(true);
    }
    for (const address of [
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.168.1.1",
      "198.18.0.1",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "::ffff:127.0.0.1",
      "::ffff:1.1.1.1",
      "64:ff9b::a00:1",
      "fd00::1",
      "fe80::1",
      "ff02::1",
      "2001::1",
      "2001:db8::1",
      "2002:7f00:1::",
      "example.com",
      "",
    ]) {
      expect(isAllowedAddress(address, none), address).toBe(false);
    }
  });

  it("can be extended by the operator, network by network", () => {
    expect(isAllowedAddress("127.0.0.1", loopback)).toBe(true);
    expect(isAllowedAddress("fd12::1", loopback)).toBe(true);
    expect(isAllowedAddress("10.0.0.1", loopback)).toBe(false);
    for (const value of ["10.0.0.0", "10.0.0.0/33", "intern/8", "true"]) {
      expect(() =>
        readAllowedNetworks({ WEBHOOK_ALLOWED_NETWORKS: value }),
      ).toThrow("WEBHOOK_ALLOWED_NETWORKS");
    }
  });
});

describe("the URL of a webhook", () => {
  it("is http or https without credentials", () => {
    expect(normalizeWebhookUrl(" https://Example.com/a?b=c#d ")).toBe(
      "https://example.com/a?b=c",
    );
    // Other ways to write an address end in the usual one, which is what is judged.
    expect(normalizeWebhookUrl("http://0x7f.1/")).toBe("http://127.0.0.1/");
    for (const url of [
      "ftp://example.com/",
      "file:///etc/passwd",
      "example.com",
      "https://user:secret@example.com/",
      `https://example.com/${"x".repeat(2000)}`,
    ]) {
      expect(normalizeWebhookUrl(url), url).toBeNull();
    }
  });
});

it("keeps every event once and in one order", () => {
  expect(
    normalizeEvents(["task.deleted", "task.created", "task.deleted"]),
  ).toEqual(["task.created", "task.deleted"]);
});

it("waits longer after every failure and gives up after the tenth", () => {
  const delays = Array.from({ length: 10 }, (_, i) => retryDelay(i + 1));
  expect(delays.at(-1)).toBeNull();
  const waits = delays.slice(0, -1).map(Number);
  expect(waits).toEqual([...waits].sort((a, b) => a - b));
  expect(waits[0]).toBe(10);
});

describe("the signature", () => {
  it("is the one of Standard Webhooks", () => {
    // The example of the reference implementation.
    expect(
      signatureHeaders(
        "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
        "msg_p5jXN8AQM9LWM0D4loKWxJek",
        '{"test": 2432232314}',
        new Date(1614265330_000),
      ),
    ).toEqual({
      "webhook-id": "msg_p5jXN8AQM9LWM0D4loKWxJek",
      "webhook-timestamp": "1614265330",
      "webhook-signature": "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
    });
  });

  it("uses a secret that is stored encrypted only", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
    const secret = createWebhookSecret();
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    const stored = await encryptWebhookSecret(secret);
    expect(stored).not.toContain(secret.slice(6, 20));
    expect(await decryptWebhookSecret(stored)).toBe(secret);
    vi.stubEnv("BETTER_AUTH_SECRET", "y".repeat(32));
    await expect(decryptWebhookSecret(stored)).rejects.toThrow();
    vi.unstubAllEnvs();
  });
});

describe("sending", () => {
  const paths: string[] = [];
  const answer: RequestListener = (request, response) => {
    paths.push(request.url!);
    const status = Number(request.url!.slice(1));
    if (!status) return; // never answers
    response.writeHead(status, { location: "/200" });
    // The rest never comes, and nobody waits for it.
    response.write("x");
  };
  const server = createServer(answer);
  let base = "";
  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });
  const post = (url: string, allowed = loopback) =>
    send(url, { "webhook-id": "1" }, "{}", allowed, 300);

  it("judges the status and follows no redirect", async () => {
    for (const [status, error] of [
      [202, null],
      [307, "redirect"],
      [404, "status"],
      [500, "status"],
    ] as const) {
      expect(await post(`http://${base}/${status}`)).toMatchObject({
        responseStatus: status,
        error,
      });
    }
    expect(paths.splice(0)).toEqual(["/202", "/307", "/404", "/500"]);
  });

  it("gives up on a receiver that does not answer", async () => {
    expect(await post(`http://${base}/slow`)).toMatchObject({
      responseStatus: null,
      error: "timeout",
    });
    paths.length = 0;
  });

  it("connects to no address that is not allowed, named or resolved", async () => {
    const blocked = { responseStatus: null, durationMs: 0, error: "address" };
    const port = base.split(":")[1];
    for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
      expect(await post(`http://${host}:${port}/200`, none), host).toEqual(
        blocked,
      );
    }
    // A name is judged by what it resolves to at this moment.
    const resolved = (allowed: typeof none) =>
      new Promise((done) =>
        guardedLookup(allowed)("localhost", { family: 4 }, (error, address) =>
          done(error ? "refused" : address),
        ),
      );
    expect(await resolved(loopback)).toBe("127.0.0.1");
    expect(await resolved(none)).toBe("refused");
    // The same answer as for a name that does not exist.
    expect(await post("http://name.invalid/", none)).toEqual(blocked);
    expect(paths).toEqual([]);
  });

  it("names what else goes wrong without details", async () => {
    expect(await post("http://127.0.0.1:1/")).toMatchObject({
      error: "connection",
    });
    expect(await post(`https://${base}/200`)).toMatchObject({ error: "tls" });
  });
});
