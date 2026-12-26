// Stands in for ClamAV in the stack of the tests (compose.ci.yaml) and speaks the part of its
// protocol that the app uses. It knows the EICAR test file, also inside a ZIP, and reports an
// encrypted ZIP like clamd with AlertEncrypted.
import { createServer } from "node:net";
import { inflateRawSync } from "node:zlib";

// In two parts, so that no scanner takes this file for the test file.
const EICAR = Buffer.from(
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$" + "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*",
);

/** The entries of a ZIP whose local headers carry the sizes, as the tests build it. */
function* entries(content) {
  let at = 0;
  while (content.length >= at + 30 && content.readUInt32LE(at) === 0x04034b50) {
    const start =
      at + 30 + content.readUInt16LE(at + 26) + content.readUInt16LE(at + 28);
    const end = start + content.readUInt32LE(at + 18);
    const encrypted = (content.readUInt16LE(at + 6) & 1) === 1;
    const data = content.subarray(start, end);
    yield {
      encrypted,
      data:
        content.readUInt16LE(at + 8) === 8 && !encrypted
          ? inflateRawSync(data)
          : data,
    };
    at = end;
  }
}

function scan(content) {
  const parts = [...entries(content)];
  if (
    content.includes(EICAR) ||
    parts.some(({ encrypted, data }) => !encrypted && data.includes(EICAR))
  ) {
    return "stream: Eicar-Test-Signature FOUND";
  }
  return parts.some(({ encrypted }) => encrypted)
    ? "stream: Heuristics.Encrypted.Zip FOUND"
    : "stream: OK";
}

/** The answer once everything has arrived, null before. */
function answer(received) {
  const end = received.indexOf(0);
  if (end < 0) return null;
  const command = received.toString("latin1", 0, end);
  if (command === "zPING") return "PONG";
  if (command === "zVERSION") {
    // Made just now, "Tue, 22 Dec 2026 07:24:01 GMT" in the order of clamd.
    const [weekday, day, month, year, time] = new Date()
      .toUTCString()
      .split(/,? /);
    return `ClamAV 1.5.5/27862/${weekday} ${month} ${day} ${time} ${year}`;
  }
  if (command !== "zINSTREAM") return "UNKNOWN COMMAND";
  const chunks = [];
  let at = end + 1;
  while (received.length >= at + 4) {
    const length = received.readUInt32BE(at);
    if (length === 0) return scan(Buffer.concat(chunks));
    chunks.push(received.subarray(at + 4, at + 4 + length));
    at += 4 + length;
  }
  return null;
}

createServer((socket) => {
  const chunks = [];
  socket.on("error", () => socket.destroy());
  socket.on("data", (chunk) => {
    chunks.push(chunk);
    // Every request ends with a null byte, so a large file is not read again for each chunk.
    if (chunk.at(-1) !== 0) return;
    const text = answer(Buffer.concat(chunks));
    if (text !== null) socket.end(`${text}\0`);
  });
}).listen(3310);
