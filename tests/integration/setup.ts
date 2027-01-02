import { appendFileSync } from "node:fs";
import http from "node:http";
import { afterAll, expect } from "vitest";
import { spend, spent } from "./stack";

// No keep-alive to the app: the synchronous psql calls block this process for so long that the server
// closes a waiting connection, which the next request would still take ("other side closed").
http.globalAgent = new http.Agent({ keepAlive: false });

const send = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  headers.set("Connection", "close");
  const since = Date.now();
  return send(input, { ...init, headers }).finally(() => spend("fetch", since));
};

const began = Date.now();
afterAll(() => {
  spend("all", began);
  appendFileSync(
    "measured.jsonl",
    `${JSON.stringify([expect.getState().testPath?.split("/").pop(), spent])}\n`,
  );
});
