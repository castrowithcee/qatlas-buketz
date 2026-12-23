/** Collects text up to the limit. */
export class TextSink {
  private parts: string[] = [];
  private length = 0;
  private marks: { at: number; id: string }[] = [];
  truncated = false;

  constructor(private readonly max: number) {}

  add(part: string): void {
    if (this.truncated || !part) return;
    const rest = this.max - this.length;
    if (part.length > rest) this.truncated = true;
    const kept = part.length > rest ? part.slice(0, rest) : part;
    this.parts.push(kept);
    this.length += kept.length;
  }

  /** What follows belongs to this page, slide or sheet. */
  section(id: string): void {
    this.marks.push({ at: this.parts.length, id });
  }

  /** The text cut at the sections; without an id what stands before the first one. */
  segments(): { id: string | null; text: string }[] {
    const marks = [{ at: 0, id: null }, ...this.marks];
    return marks.map(({ at, id }, i) => ({
      id,
      text: this.parts.slice(at, marks[i + 1]?.at).join(""),
    }));
  }
}

/** UTF-16 with BOM, else UTF-8, else Windows-1252 so that umlauts of old files survive. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes);
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export function looksBinary(bytes: Uint8Array): boolean {
  const utf16 =
    (bytes[0] === 0xff && bytes[1] === 0xfe) ||
    (bytes[0] === 0xfe && bytes[1] === 0xff);
  return !utf16 && bytes.subarray(0, 65_536).includes(0);
}
