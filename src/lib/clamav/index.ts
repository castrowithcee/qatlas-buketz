import { connect } from "node:net";
import { pipeline } from "node:stream/promises";

/**
 * Talks to clamd over its network protocol. Whatever is not clearly an answer throws, so that
 * nothing counts as clean that the scanner has not called clean.
 */

export type ScannerAddress = { host: string; port: number };

// The service of compose.yaml.
const SCANNER: ScannerAddress = { host: "clamav", port: 3310 };
const CONNECT_TIMEOUT_MS = 10_000;
const COMMAND_TIMEOUT_MS = 10_000;
// Above the two minutes that clamd gives a scan, below LOCK_TIMEOUT_SECONDS of the job.
const SCAN_TIMEOUT_MS = 240_000;
const MAX_ANSWER_LENGTH = 4096;

/** Whether files are scanned on this instance. */
export function isScanEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  // Also the number of scanner containers in compose.yaml, hence a number.
  const value = env.VIRUS_SCAN || "1";
  if (value !== "0" && value !== "1") {
    throw new Error("Environment variable VIRUS_SCAN must be 1 or 0");
  }
  return value === "1";
}

/** Sends a command with what belongs to it and returns the answer. */
async function ask(
  { host, port }: ScannerAddress,
  request: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  timeoutMs: number,
): Promise<string> {
  const socket = connect({ host, port });
  const fail = (message: string) => () => socket.destroy(new Error(message));
  const connecting = setTimeout(
    fail("The scanner cannot be reached"),
    Math.min(CONNECT_TIMEOUT_MS, timeoutMs),
  );
  const answering = setTimeout(
    fail("The scanner did not answer in time"),
    timeoutMs,
  );
  try {
    return await new Promise<string>((resolve, reject) => {
      let answer = "";
      socket.setEncoding("utf8");
      socket.on("connect", () => clearTimeout(connecting));
      socket.on("data", (chunk: string) => {
        answer += chunk;
        const end = answer.indexOf("\0");
        if (end >= 0) resolve(answer.slice(0, end));
        else if (answer.length > MAX_ANSWER_LENGTH) {
          reject(new Error("The scanner answered with too much"));
        }
      });
      socket.on("error", reject);
      socket.on("close", () =>
        reject(new Error("The scanner ended the connection without an answer")),
      );
      // Stays open for the answer.
      pipeline(request, socket, { end: false }).catch(reject);
    });
  } finally {
    clearTimeout(connecting);
    clearTimeout(answering);
    socket.destroy();
  }
}

// With the prefix z, command and answer end with a null byte.
const command = (name: string) => Buffer.from(`z${name}\0`);

async function* instream(content: AsyncIterable<Uint8Array>) {
  yield command("INSTREAM");
  for await (const chunk of content) {
    // A length of zero would end the stream early.
    if (chunk.byteLength === 0) continue;
    const length = Buffer.alloc(4);
    length.writeUInt32BE(chunk.byteLength);
    yield length;
    yield chunk;
  }
  yield Buffer.alloc(4);
}

export type ScanVerdict =
  /** unscanned: the scanner could not look at everything, because of a password or its limits. */
  { state: "clean" | "unscanned" } | { state: "blocked"; threat: string };

// Only reported with AlertExceedsMax and AlertEncrypted (compose.yaml), otherwise such a file would
// pass as OK. Malware that clamd finds in the same file has precedence there.
const NOT_SCANNABLE = /^Heuristics\.(?:Limits\.Exceeded|Encrypted)(?:\.|$)/;

export function readVerdict(answer: string): ScanVerdict {
  if (answer === "stream: OK") return { state: "clean" };
  if (answer.startsWith("INSTREAM size limit exceeded")) {
    return { state: "unscanned" };
  }
  const threat = /^stream: (.+) FOUND$/.exec(answer)?.[1];
  if (!threat) throw new Error("The scanner did not scan the content");
  return NOT_SCANNABLE.test(threat)
    ? { state: "unscanned" }
    : { state: "blocked", threat };
}

/** Streams the content to the scanner. When the content fails, the scan does too. */
export async function scanContent(
  content: AsyncIterable<Uint8Array>,
  address = SCANNER,
  timeoutMs = SCAN_TIMEOUT_MS,
): Promise<ScanVerdict> {
  return readVerdict(await ask(address, instream(content), timeoutMs));
}

/** Throws when the scanner does not answer. */
export async function pingScanner(
  address = SCANNER,
  timeoutMs = COMMAND_TIMEOUT_MS,
): Promise<void> {
  if ((await ask(address, [command("PING")], timeoutMs)) !== "PONG") {
    throw new Error("The scanner is not ready");
  }
}

export type ScannerVersion = {
  engine: string;
  /** When the signatures in use were made; null while there are none. */
  signaturesFrom: Date | null;
};

/** Throws when the scanner does not answer. */
export async function scannerVersion(
  address = SCANNER,
  timeoutMs = COMMAND_TIMEOUT_MS,
): Promise<ScannerVersion> {
  const answer = await ask(address, [command("VERSION")], timeoutMs);
  // "ClamAV 1.5.5/27862/Tue Dec 22 07:24:01 2026", the time as the container has it, which is UTC.
  const [, engine, made] =
    /^ClamAV ([^/]+)(?:\/\d+\/(.+))?$/.exec(answer) ?? [];
  if (!engine) throw new Error("The scanner did not tell its version");
  const time = made ? Date.parse(`${made} UTC`) : NaN;
  return {
    engine,
    signaturesFrom: Number.isNaN(time) ? null : new Date(time),
  };
}
