/** Recognises the format by the content and reads it. Runs in the child process only. */
import {
  cleanText,
  type Hint,
  type ListOutcome,
  type TextOutcome,
} from "@/lib/reader/protocol";
import { readHtml } from "./html";
import { Unreadable, type Limits } from "./limits";
import { officeKind, readOffice } from "./office";
import { readPdf } from "./pdf";
import { decodeText, looksBinary, TextSink } from "./text";
import { openArchive } from "./zip";

const startsWith = (data: Buffer, signature: string) =>
  data.subarray(0, signature.length).toString("latin1") === signature;

async function extract(
  data: Buffer,
  hint: Hint | undefined,
  limits: Limits,
  sink: TextSink,
): Promise<void> {
  if (startsWith(data, "%PDF-")) return readPdf(data, sink);
  if (startsWith(data, "PK\x03\x04") || startsWith(data, "PK\x05\x06")) {
    const archive = await openArchive(data, limits);
    const kind = officeKind(archive);
    // Any other archive has no text of its own.
    if (kind) await readOffice(kind, archive, sink);
    return;
  }
  if (startsWith(data, "\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1")) {
    // An encrypted Office file is an OLE container; so are the old binary formats.
    throw new Unreadable(
      data.includes(Buffer.from("EncryptedPackage", "utf16le"))
        ? "password"
        : "unsupported",
    );
  }
  if (looksBinary(data)) return;
  const text = decodeText(data);
  if (
    hint === "html" ||
    (!hint && /^\s*<(!doctype html|html)/i.test(text.slice(0, 1024)))
  ) {
    readHtml(text, sink);
  } else {
    sink.add(text);
  }
}

export async function readText(
  data: Buffer,
  hint: Hint | undefined,
  limits: Limits,
): Promise<TextOutcome> {
  const sink = new TextSink(limits.textChars);
  await extract(data, hint, limits, sink);
  const text = cleanText(sink.toString())
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text
    ? { status: "text", text, truncated: sink.truncated }
    : { status: "empty" };
}

export async function listEntries(
  data: Buffer,
  limits: Limits,
): Promise<ListOutcome> {
  const { entries } = await openArchive(data, limits);
  if (entries.reduce((sum, e) => sum + e.size, 0) > limits.inflatedBytes) {
    throw new Unreadable("too-large");
  }
  return {
    status: "entries",
    entries: entries.map(({ path, size, directory, encrypted }) => ({
      path,
      size,
      directory,
      encrypted,
    })),
  };
}

export async function readEntry(
  data: Buffer,
  index: number,
  limits: Limits,
): Promise<Buffer> {
  const archive = await openArchive(data, limits);
  const entry = archive.entries[index];
  if (!entry) throw new Unreadable("unsupported");
  return archive.inflate(entry);
}
