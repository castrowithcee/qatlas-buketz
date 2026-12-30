import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readText, ReaderUnavailableError } from "./client";
import { MAX_TEXT_CHARS } from "./protocol";

let server: Server;
let baseUrl: string;
let answer = "";

beforeAll(async () => {
  server = createServer((request, response) => {
    request.resume();
    request.on("end", () => response.end(answer));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});

const read = (url = baseUrl) => readText(Buffer.from("x"), { baseUrl: url });
const textAnswer = (text: string) =>
  JSON.stringify({ status: "text", text, truncated: false });

describe("reader client", () => {
  it("cleans the text of characters the database cannot hold", async () => {
    answer = textAnswer("a\u0000b\ud800c\u0007d");
    expect(await read()).toMatchObject({ text: "abcd" });
  });

  it.each([
    ["invalid JSON", "{nonsense"],
    ["an unknown reason", '{"status":"unreadable","reason":"x"}'],
    ["too long a text", textAnswer("a".repeat(MAX_TEXT_CHARS + 1))],
    ["too large an answer", " ".repeat(MAX_TEXT_CHARS * 6 + 2048)],
  ])("rejects %s", async (_, body) => {
    answer = body;
    await expect(read()).rejects.toThrow(ReaderUnavailableError);
  });

  it("reports an unreachable service as worth retrying", async () => {
    await expect(read("http://127.0.0.1:1")).rejects.toThrow(
      ReaderUnavailableError,
    );
  });

  it("brings no reading library into app or worker", async () => {
    const result = await build({
      entryPoints: ["src/lib/reader/client.ts"],
      bundle: true,
      platform: "node",
      write: false,
      metafile: true,
    });
    expect(
      Object.keys(result.metafile.inputs).filter((path) =>
        /pdfjs|parse5|yauzl|saxes|ical\.js|src\/reader\//.test(path),
      ),
    ).toEqual([]);
  });
});
