import { afterEach, describe, expect, it, vi } from "vitest";
import { filesOfImages } from "./embedded-images";

const PNG = Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1");
const JPEG = Buffer.from("\xff\xd8\xff\xe0", "latin1");
const image = (fileId: string, bytes: Uint8Array, mimeType = "image/png") => ({
  fileId,
  mimeType,
  bytes,
  elementIds: [`of-${fileId}`],
});

afterEach(() => vi.unstubAllEnvs());

describe("the files of embedded images", () => {
  it("are one for each content, of the type that it has", () => {
    const found = filesOfImages([
      image("a", PNG),
      // Whatever the file says it is.
      image("b", JPEG, "image/svg+xml"),
      image("c", PNG, "image/webp"),
    ]);
    if (found.status !== "ok") throw new Error(found.status);
    const { files, stored } = found;
    expect(files.map(({ name, content }) => [name, content])).toEqual([
      ["Bild 1.png", PNG],
      ["Bild 2.jpg", JPEG],
    ]);
    const [first, second] = files.map(({ id }) => id);
    expect(first).not.toBe(second);
    expect([...stored]).toEqual([
      ["a", first],
      ["b", second],
      ["c", first],
    ]);
    expect(filesOfImages([])).toMatchObject({ files: [] });
  });

  it("are none for what no browser may show in place, or is too large", () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const disguised = Buffer.concat([PNG, Buffer.from("<svg onload=x>")]);
    for (const bytes of [svg, disguised, Buffer.alloc(0)]) {
      expect(filesOfImages([image("a", PNG), image("b", bytes)])).toEqual({
        status: "unsupported_image",
        at: "b",
      });
    }
    vi.stubEnv("STORAGE_MAX_FILE_BYTES", "100");
    const large = Buffer.concat([PNG, Buffer.alloc(100)]);
    expect(filesOfImages([image("a", large)])).toEqual({
      status: "image_too_large",
      at: "a",
    });
  });
});
