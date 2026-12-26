import { once } from "node:events";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDomainCheck } from "./server";

let server: ReturnType<typeof createDomainCheck> | undefined;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

async function start(...args: Parameters<typeof createDomainCheck>) {
  server = createDomainCheck(...args);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return (path: string, method = "GET") =>
    new Promise<number>((resolve, reject) => {
      request({ port, host: "127.0.0.1", path, method }, (response) => {
        response.resume();
        resolve(response.statusCode!);
      })
        .on("error", reject)
        .end();
    });
}

const served = async (name: string) =>
  name === "docs.example.com" ? "link" : null;

describe("the check for the reverse proxy", () => {
  it("says 200 for a served domain alone and has nothing else", async () => {
    const ask = await start(served);
    expect(await ask("/domain?domain=Docs.Example.com.")).toBe(200);
    for (const path of [
      "/domain?domain=other.example.com",
      "/domain?domain=127.0.0.1",
      "/domain",
      "/domain?domain=docs.example.com&domain=docs.example.com",
      "/?domain=docs.example.com",
      `/domain?domain=docs.example.com&x=${"a".repeat(600)}`,
    ]) {
      expect(await ask(path), path).toBe(404);
    }
    expect(await ask("/domain?domain=docs.example.com", "POST")).toBe(405);
  });

  it("asks once for a name it has just answered, also an unknown one, and keeps few", async () => {
    const resolve = vi.fn(served);
    const ask = await start(resolve, { cacheSize: 2 });
    for (const name of ["a.example", "a.example", "b.example", "c.example"]) {
      await ask(`/domain?domain=${name}`);
    }
    expect(resolve).toHaveBeenCalledTimes(3);
    await ask("/domain?domain=a.example");
    expect(resolve).toHaveBeenCalledTimes(4);
  });

  it("soon asks again for a domain that was served", async () => {
    const resolve = vi.fn(served).mockResolvedValueOnce("link");
    const ask = await start(resolve, { servedMs: 0 });
    expect(await ask("/domain?domain=ended.example")).toBe(200);
    expect(await ask("/domain?domain=ended.example")).toBe(404);
  });

  it("says 503 when too much is asked, too slow or broken, never 200", async () => {
    const hanging = await start(() => new Promise(() => {}), {
      concurrent: 1,
      timeoutMs: 50,
    });
    expect(
      await Promise.all([
        hanging("/domain?domain=a.example"),
        hanging("/domain?domain=b.example"),
      ]),
    ).toEqual([503, 503]);
    server!.close();
    const limited = await start(served, { perSecond: 0 });
    expect(await limited("/domain?domain=docs.example.com")).toBe(503);
    server!.close();
    const broken = await start(async () => {
      throw new Error("no database");
    });
    expect(await broken("/domain?domain=docs.example.com")).toBe(503);
  });
});
