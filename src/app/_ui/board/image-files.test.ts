import { afterEach, describe, expect, it, vi } from "vitest";
import { NOT_AN_IMAGE, storedImages, withoutScene } from "./image-files";

const chunk = (type: string, content: string) => {
  const bytes = new Uint8Array(12 + content.length);
  new DataView(bytes.buffer).setUint32(0, content.length);
  bytes.set(new TextEncoder().encode(type + content), 4);
  return bytes;
};
const png = (...chunks: Uint8Array<ArrayBuffer>[]) =>
  new File(
    [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), ...chunks],
    "bild.png",
    { type: "image/png" },
  );
const bytesOf = async (file: Blob) => new Uint8Array(await file.arrayBuffer());

afterEach(() => vi.unstubAllGlobals());

describe("an image for a board", () => {
  it("does not bring a drawing along that would replace the board", async () => {
    const scene = chunk("tEXt", 'application/vnd.excalidraw+json\0{"a":1}');
    const [head, end] = [chunk("IHDR", "x".repeat(13)), chunk("IEND", "")];
    const cleaned = await withoutScene(png(head, scene, end));
    expect(await bytesOf(cleaned)).toEqual(await bytesOf(png(head, end)));
    expect(cleaned).toMatchObject({ name: "bild.png", type: "image/png" });

    const plain = png(head, chunk("tEXt", "Title\0Haus"), end);
    expect(await withoutScene(plain)).toBe(plain);
    const other = new File(["kein PNG"], "x.png", { type: "image/png" });
    expect(await withoutScene(other)).toBe(other);
  });

  const target = { kind: "project", id: "p", maxFileBytes: 100 } as const;

  it("goes into the storage and is named by its file", async () => {
    const sent: { url: string; body: unknown }[] = [];
    let answer = { status: 201, contentType: "image/png" };
    vi.stubGlobal(
      "XMLHttpRequest",
      class {
        upload = {};
        status = 0;
        responseText = "";
        onloadend = () => {};
        private url = "";
        open(_: string, url: string) {
          this.url = url;
        }
        setRequestHeader() {}
        send(body: unknown) {
          sent.push({ url: this.url, body });
          this.status = answer.status;
          const { contentType } = answer;
          this.responseText = JSON.stringify({ id: "file-1", contentType });
          queueMicrotask(() => this.onloadend());
        }
      },
    );
    const { store } = storedImages(target);
    const file = png();
    await expect(store!(file)).resolves.toBe("file-1");
    expect(sent[0]).toMatchObject({
      url: "/api/v1/projects/p/files?name=bild.png",
      body: file,
    });
    // By its name an image, by its content none that is shown.
    answer = { status: 201, contentType: "image/svg+xml" };
    await expect(store!(file)).rejects.toThrow(NOT_AN_IMAGE);
    answer = { status: 403, contentType: "" };
    await expect(store!(file)).rejects.toThrow("Berechtigung");
  });

  it("is refused before it is sent", async () => {
    const { store } = storedImages(target);
    const svg = new File(["<svg/>"], "x.svg", { type: "image/svg+xml" });
    await expect(store!(svg)).rejects.toThrow(NOT_AN_IMAGE);
    const large = new File(["x".repeat(101)], "x", { type: "image/png" });
    await expect(store!(large)).rejects.toThrow("zu groß");
    expect(storedImages(null).store).toBeUndefined();
  });
});
