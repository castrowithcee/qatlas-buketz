import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requestPreview } from "./fetcher-client";

const PNG = Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1");
const good = {
  status: "ok",
  title: "Title",
  description: null,
  siteName: null,
  image: { contentType: "text/html", data: PNG.toString("base64") },
  icon: null,
};

let answer: (response: ServerResponse) => void;
const server = createServer((request, response) => {
  request.resume();
  answer(response);
});
let baseUrl: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const ask = (next: typeof answer) => {
  answer = next;
  return requestPreview("http://example.org/", { baseUrl, timeoutMs: 500 });
};
const json = (body: unknown, status = 200) =>
  ask((response) => {
    response.writeHead(status);
    response.end(typeof body === "string" ? body : JSON.stringify(body));
  });

describe("requestPreview", () => {
  it("takes the type of a picture from its content", async () => {
    expect(await json(good)).toMatchObject({
      kind: "ok",
      title: "Title",
      image: { contentType: "image/png", data: PNG },
    });
  });

  it.each([
    ["markup", Buffer.from("<svg/>")],
    ["too large", Buffer.concat([PNG, Buffer.alloc(256 * 1024)])],
  ])("drops an icon that is %s", async (_, data) => {
    const icon = { contentType: "image/png", data: data.toString("base64") };
    expect(await json({ ...good, icon })).toMatchObject({
      kind: "ok",
      icon: null,
    });
  });

  it("passes on that a page is not available", async () => {
    expect(
      await json({ status: "unavailable", reason: "blocked-address" }),
    ).toEqual({ kind: "unavailable", reason: "blocked-address" });
  });

  it.each([
    ["no JSON", "<html>"],
    ["another shape", { status: "ok" }],
    ["an unknown reason", { status: "unavailable", reason: "because" }],
    ["a NUL in a text", { ...good, title: "a\u0000b" }],
    ["a lone surrogate", { ...good, title: "a\ud800" }],
    ["too long a text", { ...good, title: "a".repeat(301) }],
    ["no base64", { ...good, image: { contentType: "x", data: "!!" } }],
    ["too large", "a".repeat(4 * 1024 * 1024)],
  ])("asks again after %s", async (_, body) => {
    expect(await json(body)).toEqual({ kind: "retry" });
  });

  it("asks again when the service is busy, slow or gone", async () => {
    expect(await json({ status: "busy" }, 503)).toEqual({ kind: "retry" });
    expect(await ask(() => {})).toEqual({ kind: "retry" });
    expect(
      await requestPreview("http://example.org/", {
        baseUrl: "http://127.0.0.1:1",
      }),
    ).toEqual({ kind: "retry" });
  });
});
