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
  const { text, sections } = assemble(sink);
  return text
    ? {
        status: "text",
        text,
        truncated: sink.truncated,
        ...(sections.ids.length > 0 && { sections }),
      }
    : { status: "empty" };
}

/** Tidies each section by itself, so that where it begins holds for the final text. */
function assemble(sink: TextSink) {
  const parts: string[] = [];
  const sections = { starts: [] as number[], ids: [] as string[] };
  let start = 1;
  for (const { id, text } of sink.segments()) {
    let part = cleanText(text)
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (!part) continue;
    if (id) {
      // The search index is in NFC, which would shift the positions after it.
      part = part.normalize("NFC");
      sections.starts.push(start);
      sections.ids.push(id);
    }
    parts.push(part);
    // In code points, as the database counts.
    start += [...part].length + 1;
  }
  return { text: parts.join("\n"), sections };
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
    entries: entries.map(({ path, size, directory, encrypted, link }) => ({
      path,
      size,
      directory,
      encrypted,
      ...(link && { link }),
    })),
  };
}

/** The bytes of the entries one after the other. Each has the size that listEntries tells. */
export async function readEntries(
  data: Buffer,
  indexes: number[],
  limits: Limits,
): Promise<Buffer> {
  const archive = await openArchive(data, {
    ...limits,
    inflatedBytes: Math.min(limits.inflatedBytes, limits.partBytes),
  });
  const contents: Buffer[] = [];
  for (const index of indexes) {
    const entry = archive.entries[index];
    if (!entry) throw new Unreadable("unsupported");
    contents.push(await archive.inflate(entry));
  }
  return Buffer.concat(contents);
}
