import { fromBuffer, type Entry, type ZipFile } from "yauzl";
import { Unreadable, type Limits } from "./limits";

export type ArchiveEntry = {
  path: string;
  size: number;
  directory: boolean;
  encrypted: boolean;
  link: boolean;
  raw: Entry;
};

export type Archive = {
  entries: ArchiveEntry[];
  /** Inflates one entry; the bytes of all calls count against the limit. */
  inflate(entry: ArchiveEntry): Promise<Buffer>;
};

export async function openArchive(
  data: Buffer,
  limits: Limits,
): Promise<Archive> {
  const zip = await new Promise<ZipFile>((resolve, reject) => {
    // Names stay raw: paths are only text here, and yauzl would reject the whole archive for "..".
    fromBuffer(
      data,
      { lazyEntries: true, decodeStrings: false },
      (error, file) =>
        error ? reject(new Unreadable("damaged")) : resolve(file),
    );
  });
  if (zip.entryCount > limits.entries) throw new Unreadable("too-large");

  const entries: ArchiveEntry[] = [];
  await new Promise<void>((resolve, reject) => {
    zip.on("error", () => reject(new Unreadable("damaged")));
    zip.on("end", resolve);
    zip.on("entry", (raw: Entry) => {
      if (entries.length >= limits.entries) {
        return reject(new Unreadable("too-large"));
      }
      const path = (raw.fileName as unknown as Buffer).toString("utf8");
      entries.push({
        path,
        size: raw.uncompressedSize,
        directory: path.endsWith("/"),
        encrypted: (raw.generalPurposeBitFlag & 1) !== 0,
        // The mode of a Unix system is in the upper half.
        link: ((raw.externalFileAttributes >>> 16) & 0o170000) === 0o120000,
        raw,
      });
      zip.readEntry();
    });
    zip.readEntry();
  });

  let total = 0;
  return {
    entries,
    async inflate(entry) {
      if (entry.encrypted) throw new Unreadable("password");
      const chunks: Buffer[] = [];
      let size = 0;
      await new Promise<void>((resolve, reject) => {
        zip.openReadStream(entry.raw, (error, stream) => {
          if (error) return reject(new Unreadable("damaged"));
          stream.on("data", (chunk: Buffer) => {
            size += chunk.length;
            total += chunk.length;
            if (size > limits.partBytes || total > limits.inflatedBytes) {
              stream.destroy();
              return reject(new Unreadable("too-large"));
            }
            chunks.push(chunk);
          });
          stream.on("error", () => reject(new Unreadable("damaged")));
          stream.on("end", resolve);
        });
      });
      return Buffer.concat(chunks);
    },
  };
}
