import { createServer, type AddressInfo, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  isScanEnabled,
  pingScanner,
  readVerdict,
  scanContent,
  scannerVersion,
} from "./index";

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

/** A server that hands what it received to answer after every chunk and sends what that returns. */
async function scanner(answer: (received: Buffer) => string | null) {
  const received: Buffer[] = [];
  server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => {
      received.push(chunk);
      const text = answer(Buffer.concat(received));
      if (text !== null) socket.end(text);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    address: { host: "127.0.0.1", port },
    received: () => Buffer.concat(received),
  };
}
const END = Buffer.alloc(4);
const whenComplete = (text: string) => (received: Buffer) =>
  received.subarray(-4).equals(END) ? text : null;
async function* of(...chunks: string[]) {
  for (const chunk of chunks) yield Buffer.from(chunk);
}

describe("scanContent", () => {
  it("sends the content in chunks with their length", async () => {
    const { address, received } = await scanner(whenComplete("stream: OK\0"));
    expect(await scanContent(of("abc", "", "de"), address)).toEqual({
      state: "clean",
    });
    expect(received().toString("latin1")).toBe(
      "zINSTREAM\0\0\0\0\x03abc\0\0\0\x02de\0\0\0\0",
    );
  });

  it("scans an empty content", async () => {
    const { address } = await scanner(whenComplete("stream: OK\0"));
    expect(await scanContent(of(), address)).toEqual({ state: "clean" });
  });

  it("names what was found", async () => {
    const { address } = await scanner(
      whenComplete("stream: Win.Test-1 FOUND\0"),
    );
    expect(await scanContent(of("x"), address)).toEqual({
      state: "blocked",
      threat: "Win.Test-1",
    });
  });

  it("takes an answer that comes before the end of the content", async () => {
    const { address } = await scanner(() => "INSTREAM size limit exceeded.\0");
    async function* endless() {
      yield Buffer.from("x");
      await new Promise(() => undefined);
    }
    expect(await scanContent(endless(), address)).toEqual({
      state: "unscanned",
    });
  });

  it("gives no verdict without a complete answer", async () => {
    const cut = await scanner(whenComplete("stream: OK"));
    await expect(scanContent(of("x"), cut.address)).rejects.toThrow(
      "without an answer",
    );
    server!.close();
    await expect(scanContent(of("x"), cut.address)).rejects.toThrow();
    const silent = await scanner(() => null);
    await expect(scanContent(of("x"), silent.address, 50)).rejects.toThrow(
      "in time",
    );
  });

  it("does not finish a content that breaks off", async () => {
    const { address, received } = await scanner(whenComplete("stream: OK\0"));
    async function* broken() {
      yield Buffer.from("x");
      throw new Error("storage gone");
    }
    await expect(scanContent(broken(), address)).rejects.toThrow(
      "storage gone",
    );
    expect(received().subarray(-4).equals(END)).toBe(false);
  });
});

describe("readVerdict", () => {
  it("never calls clean or blocked what could not be scanned", () => {
    for (const name of [
      "Heuristics.Encrypted.Zip",
      "Heuristics.Encrypted.PDF",
      "Heuristics.Limits.Exceeded",
      "Heuristics.Limits.Exceeded.MaxFileSize",
      "Heuristics.Limits.Exceeded.MaxRecursion",
    ]) {
      expect(readVerdict(`stream: ${name} FOUND`), name).toEqual({
        state: "unscanned",
      });
    }
    // Other heuristics are findings.
    expect(readVerdict("stream: Heuristics.Phishing.Email FOUND")).toEqual({
      state: "blocked",
      threat: "Heuristics.Phishing.Email",
    });
  });

  it("throws for everything else", () => {
    for (const answer of [
      "",
      "OK",
      "stream: OK ",
      "stream:  FOUND",
      "stream: Can't allocate memory ERROR",
      "UNKNOWN COMMAND",
    ]) {
      expect(() => readVerdict(answer), answer).toThrow();
    }
  });
});

describe("the state of the scanner", () => {
  it("answers a ping", async () => {
    const { address, received } = await scanner(() => "PONG\0");
    await pingScanner(address);
    expect(received().toString()).toBe("zPING\0");
    server!.close();
    const other = await scanner(() => "UNKNOWN COMMAND\0");
    await expect(pingScanner(other.address)).rejects.toThrow("not ready");
  });

  it("tells the age of the signatures", async () => {
    const { address } = await scanner(
      () => "ClamAV 1.5.5/27862/Wed Dec  2 07:24:01 2026\0",
    );
    expect(await scannerVersion(address)).toEqual({
      engine: "1.5.5",
      signaturesFrom: new Date("2026-12-02T07:24:01Z"),
    });
    server!.close();
    const empty = await scanner(() => "ClamAV 1.5.5\0");
    expect(await scannerVersion(empty.address)).toEqual({
      engine: "1.5.5",
      signaturesFrom: null,
    });
  });
});

describe("isScanEnabled", () => {
  it("is on unless turned off", () => {
    expect(isScanEnabled({})).toBe(true);
    expect(isScanEnabled({ VIRUS_SCAN: "" })).toBe(true);
    expect(isScanEnabled({ VIRUS_SCAN: "1" })).toBe(true);
    expect(isScanEnabled({ VIRUS_SCAN: "0" })).toBe(false);
    expect(() => isScanEnabled({ VIRUS_SCAN: "false" })).toThrow("VIRUS_SCAN");
  });
});
