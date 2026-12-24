import { buffer } from "node:stream/consumers";
import { expect } from "vitest";
import { fromBuffer, type Entry, type ZipFile } from "yauzl";

/** The content of every entry by its name. */
export async function unpacked(archive: Buffer): Promise<Map<string, Buffer>> {
  const zip = await new Promise<ZipFile>((resolve, reject) =>
    fromBuffer(archive, { lazyEntries: true }, (error, found) =>
      error ? reject(error) : resolve(found),
    ),
  );
  const found = new Map<string, Buffer>();
  return new Promise((resolve, reject) => {
    zip.on("error", reject);
    zip.on("end", () => resolve(found));
    zip.on("entry", (entry: Entry) =>
      zip.openReadStream(entry, (error, stream) => {
        if (error) return reject(error);
        buffer(stream).then((content) => {
          expect(found.has(entry.fileName)).toBe(false);
          found.set(entry.fileName, content);
          zip.readEntry();
        }, reject);
      }),
    );
    zip.readEntry();
  });
}
