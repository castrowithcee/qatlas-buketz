import { createServer, request, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { refuseTrace } from "./refuse-trace";

const { emit } = Server.prototype;
const handler = vi.fn((_request, response) => response.end("ok"));
// Made before, like the one of Next.js.
const server = createServer(handler);

beforeAll(async () => {
  refuseTrace();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterAll(() => {
  Server.prototype.emit = emit;
  server.close();
});

const ask = (method: string) =>
  new Promise<{ status?: number; headers: Record<string, unknown> }>(
    (resolve, reject) => {
      const { port } = server.address() as AddressInfo;
      request({ port, method }, (response) => {
        response.resume();
        resolve({ status: response.statusCode, headers: response.headers });
      })
        .on("error", reject)
        .end();
    },
  );

it("refuses TRACE and nothing else", async () => {
  const refused = await ask("TRACE");
  expect(refused.status).toBe(405);
  expect(refused.headers).toMatchObject({
    allow: expect.stringContaining("GET"),
    "x-content-type-options": "nosniff",
  });
  expect(handler).not.toHaveBeenCalled();
  for (const method of ["GET", "POST", "OPTIONS"]) {
    expect((await ask(method)).status, method).toBe(200);
  }
  expect(handler).toHaveBeenCalledTimes(3);
});
