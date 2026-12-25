// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SYMBOL_IMAGE_MAX_BYTES } from "@/lib/symbols/rules";
import {
  fitScreen,
  fitSquare,
  toSignInPicture,
  toSymbolImage,
} from "./symbol-image";

describe("the square around an image", () => {
  it("holds all of a wide or high one", () => {
    expect(fitSquare(1200, 300, false)).toEqual({
      edge: 256,
      x: 0,
      y: 96,
      width: 256,
      height: 64,
    });
    expect(fitSquare(300, 1200, false)).toMatchObject({ x: 96, y: 0 });
  });

  it("blows up shapes but no pixels, and loses no side", () => {
    expect(fitSquare(24, 24, false).edge).toBe(24);
    expect(fitSquare(24, 24, true)).toMatchObject({ edge: 256, width: 256 });
    expect(fitSquare(10_000, 1, false).height).toBe(1);
  });
});

describe("the picture behind a sign-in", () => {
  it("fills a screen and no more, and loses the ends of a very long one", () => {
    expect(fitScreen(6000, 4000, false)).toEqual({
      ...{ x: 0, y: 0, width: 1920, height: 1280 },
      canvas: { width: 1920, height: 1280 },
    });
    expect(fitScreen(24_000, 1200, false)).toMatchObject({
      ...{ x: -10_800, width: 24_000 },
      canvas: { width: 2400, height: 1200 },
    });
  });

  it("leaves a small one as it is, a shape gets as large as the screen", () => {
    expect(fitScreen(1, 1, false).canvas).toEqual({ width: 1, height: 1 });
    expect(fitScreen(24, 24, true).canvas).toEqual({
      width: 1920,
      height: 1920,
    });
  });
});

describe("making an image ready", () => {
  /** How large the canvas gets in each type. */
  let sizes: Record<string, number>;
  const drawn = vi.fn();
  const revoked = vi.fn();
  let canLoad = true;

  beforeEach(() => {
    canLoad = true;
    vi.stubGlobal(
      "Image",
      class {
        naturalWidth = 400;
        naturalHeight = 100;
        onload = () => {};
        onerror = () => {};
        set src(_: string) {
          queueMicrotask(() => (canLoad ? this.onload() : this.onerror()));
        }
      },
    );
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(revoked);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      fillRect: vi.fn(),
      drawImage: drawn,
    } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
      (done, type) =>
        done(new Blob([new Uint8Array(sizes[type!] ?? 0)], { type })),
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    drawn.mockClear();
    revoked.mockClear();
  });
  const file = (type = "image/png") => new File(["x"], "logo", { type });

  it("takes the first type that is small enough", async () => {
    sizes = { "image/png": 10 };
    expect((await toSymbolImage(file())).type).toBe("image/png");
    expect(drawn.mock.lastCall!.slice(1)).toEqual([0, 96, 256, 64]);
    sizes = { "image/png": SYMBOL_IMAGE_MAX_BYTES + 1, "image/webp": 10 };
    expect((await toSymbolImage(file())).type).toBe("image/webp");
    expect(revoked).toHaveBeenCalledTimes(2);
  });

  it("says why it does not take one", async () => {
    const tooMuch = SYMBOL_IMAGE_MAX_BYTES + 1;
    sizes = {
      "image/png": tooMuch,
      "image/webp": tooMuch,
      "image/jpeg": tooMuch,
    };
    await expect(toSymbolImage(file())).rejects.toThrow("klein genug");
    canLoad = false;
    await expect(toSymbolImage(file("text/plain"))).rejects.toThrow("lesen");
    const large = file();
    Object.defineProperty(large, "size", { value: 21 * 1024 * 1024 });
    await expect(toSymbolImage(large)).rejects.toThrow("20 MB");
  });

  it("names the picture of a sign-in after its file, small enough for the server", async () => {
    sizes = { "image/webp": 1_000_001, "image/jpeg": 1_000_000 };
    const made = await toSignInPicture(new File(["x"], "Weinberg.im.Mai.png"));
    expect([made.name, made.type]).toEqual([
      "Weinberg.im.Mai.jpg",
      "image/jpeg",
    ]);
  });
});
