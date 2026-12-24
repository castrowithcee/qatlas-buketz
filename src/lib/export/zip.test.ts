import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { describe, expect, it } from "vitest";
import {
  fromBuffer,
  fromRandomAccessReader,
  RandomAccessReader,
  type Entry,
  type ZipFile,
} from "yauzl";
import { zip, type ZipEntry } from "./zip";

async function* each(...entries: ZipEntry[]) {
  yield* entries;
}

/** The entries by the directory; yauzl checks the sizes of what is read. */
function entriesOf(file: ZipFile): Promise<Entry[]> {
  return new Promise((resolve, reject) => {
    const entries: Entry[] = [];
    file.on("error", reject);
    file.on("end", () => resolve(entries));
    file.on("entry", (entry: Entry) => {
      entries.push(entry);
      file.readEntry();
    });
    file.readEntry();
  });
}
const streamOf = (file: ZipFile, entry: Entry) =>
  new Promise<Readable>((resolve, reject) =>
    file.openReadStream(entry, (error, stream) =>
      error ? reject(error) : resolve(stream),
    ),
  );
const options = { lazyEntries: true, autoClose: false };
const openArchive = (archive: Buffer) =>
  new Promise<ZipFile>((resolve, reject) =>
    fromBuffer(archive, options, (error, file) =>
      error ? reject(error) : resolve(file),
    ),
  );

function checkWithUnzip(archive: Buffer) {
  try {
    execFileSync("unzip", ["-v"], { stdio: "ignore" });
  } catch {
    return;
  }
  const directory = mkdtempSync(join(tmpdir(), "zip-"));
  try {
    const path = join(directory, "a.zip");
    writeFileSync(path, archive);
    execFileSync("unzip", ["-tq", path]);
  } finally {
    rmSync(directory, { recursive: true });
  }
}

const ZERO = Buffer.alloc(64 * 1024 * 1024);
/** An archive whose content is mostly ZERO, of which only the rest is held. */
class SparseReader extends RandomAccessReader {
  constructor(private readonly parts: { start: number; data: Buffer }[]) {
    super();
  }
  override _readStreamForRange(start: number, end: number) {
    const found = Buffer.alloc(end - start);
    for (const part of this.parts) {
      const from = Math.max(start, part.start);
      const to = Math.min(end, part.start + part.data.length);
      if (from < to) {
        part.data.copy(found, from - start, from - part.start, to - part.start);
      }
    }
    return Readable.from([found]);
  }
}

describe("a ZIP", () => {
  it("holds packed and stored content of any number of chunks", async () => {
    const long = Buffer.from(
      Array.from({ length: 50_000 }, (_, i) => `Zeile ${i}`).join("\n"),
    );
    const archive = await buffer(
      zip(
        each(
          {
            name: "Übersicht.json",
            content: Readable.from([
              long.subarray(0, 100_000),
              Buffer.alloc(0),
              long.subarray(100_000),
            ]),
          },
          { name: "leer", content: Readable.from([]), size: 0 },
          {
            name: "leer gespeichert",
            content: Readable.from([]),
            size: 0,
            stored: true,
          },
          {
            name: "a/b.bin",
            content: Readable.from([Buffer.from("ab"), Buffer.from("cd")]),
            size: 4,
            stored: true,
          },
          { name: "c.md", data: Buffer.from("eins") },
        ),
      ),
    );
    const file = await openArchive(archive);
    const entries = await entriesOf(file);
    const contents = [];
    for (const entry of entries) {
      contents.push(await buffer(await streamOf(file, entry)));
    }
    expect(entries.map(({ fileName }) => fileName)).toEqual([
      "Übersicht.json",
      "leer",
      "leer gespeichert",
      "a/b.bin",
      "c.md",
    ]);
    expect(contents[0]!.equals(long)).toBe(true);
    expect(contents.slice(1).map(String)).toEqual(["", "", "abcd", "eins"]);
    expect(entries[0]!.compressedSize).toBeLessThan(long.length / 2);
    expect(entries.map(({ compressionMethod }) => compressionMethod)).toEqual([
      8, 8, 0, 0, 8,
    ]);
    // Sizes in the descriptor: of eight bytes where the header left room for any, else of four.
    const first = entries[0]!;
    const data = 30 + archive.readUInt16LE(26) + archive.readUInt16LE(28);
    const end = data + first.compressedSize;
    expect(archive.readUInt32LE(end)).toBe(0x08074b50);
    expect(archive.readUInt32LE(end + 4)).toBe(first.crc32);
    expect(archive.readBigUInt64LE(end + 16)).toBe(BigInt(long.length));
    expect(entries[1]!.relativeOffsetOfLocalHeader).toBe(end + 24);
    // What is known at once is told at once, for readers that go from entry to entry.
    const last = entries[4]!;
    const header = last.relativeOffsetOfLocalHeader;
    expect(archive.readUInt16LE(header + 6)).toBe(0x0800);
    expect(archive.readUInt32LE(header + 14)).toBe(last.crc32);
    expect(archive.readUInt32LE(header + 18)).toBe(last.compressedSize);
    expect(archive.readUInt32LE(header + 22)).toBe(4);
    checkWithUnzip(archive);
  });

  it("is a valid one without any entry", async () => {
    const archive = await buffer(zip(each()));
    expect(await entriesOf(await openArchive(archive))).toEqual([]);
  });

  it("has more entries than fit without ZIP64", async () => {
    const count = 65_536;
    async function* one(text: string) {
      yield Buffer.from(text);
    }
    async function* many() {
      for (let i = 0; i < count; i++) {
        // Compressing each of them would take most of the time.
        yield { name: `${i}`, content: one(`${i}`), size: 5, stored: true };
      }
    }
    const archive = await buffer(zip(many()));
    const file = await openArchive(archive);
    expect(file.entryCount).toBe(count);
    const entries = await entriesOf(file);
    expect(entries).toHaveLength(count);
    expect(String(await buffer(await streamOf(file, entries.at(-1)!)))).toBe(
      "65535",
    );
  });

  it("has entries and offsets beyond four gigabytes", async () => {
    const chunks = 65;
    const size = chunks * ZERO.length;
    expect(size).toBeGreaterThan(2 ** 32);
    async function* zeros() {
      for (let i = 0; i < chunks; i++) yield ZERO;
    }
    const parts: { start: number; data: Buffer }[] = [];
    let length = 0;
    for await (const data of zip(
      each(
        { name: "groß", content: zeros(), size, stored: true },
        { name: "danach", data: Buffer.from("Ende") },
      ),
    )) {
      if (data !== ZERO) parts.push({ start: length, data });
      length += data.length;
    }
    const file = await new Promise<ZipFile>((resolve, reject) =>
      fromRandomAccessReader(
        new SparseReader(parts),
        length,
        options,
        (error, found) => (error ? reject(error) : resolve(found)),
      ),
    );
    const [large, after] = await entriesOf(file);
    expect(large).toMatchObject({
      uncompressedSize: size,
      compressedSize: size,
      relativeOffsetOfLocalHeader: 0,
    });
    expect(after!.relativeOffsetOfLocalHeader).toBeGreaterThan(size);
    expect(String(await buffer(await streamOf(file, after!)))).toBe("Ende");
  });

  it("closes the content that it is reading when nobody reads on", async () => {
    const content = Readable.from([Buffer.from("a"), Buffer.from("b")]);
    const archive = zip(each({ name: "a", content, size: 2, stored: true }));
    await archive.next();
    await archive.next();
    await archive.return(undefined);
    expect(content.destroyed).toBe(true);
  });
});
