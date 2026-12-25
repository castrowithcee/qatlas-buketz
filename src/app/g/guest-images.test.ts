import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GUEST_LIMITS } from "@/lib/boards/guest-rules";
import { guestImages, type GuestImages } from "./guest-images";

const FILE = "0198c5a2-0000-7000-8000-000000000001";
const ask = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();
const revoked = vi.fn();
let images: GuestImages;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", ask.mockReset());
  let count = 0;
  URL.createObjectURL = () => `blob:${++count}`;
  URL.revokeObjectURL = revoked.mockReset();
  images = guestImages("link");
});
afterEach(() => {
  images.forget();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const missing = () => Promise.resolve(new Response(null, { status: 404 }));
const there = () => Promise.resolve(new Response("bytes"));
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

it("shows an image of somebody else once the app hands it out", async () => {
  ask.mockImplementation(missing);
  const shown = vi.fn();
  // The surface asks again with every change of the board.
  void images.resolve(FILE).then(shown);
  void images.resolve(FILE);
  await pass(10 * 60_000);
  expect(shown).not.toHaveBeenCalled();
  // Rarer and rarer.
  expect(ask.mock.calls.length).toBeLessThan(12);
  expect(ask.mock.calls[0]![0]).toBe(`/g/link/bilder/${FILE}`);
  ask.mockImplementation(there);
  await pass(120_000);
  expect(shown).toHaveBeenCalledExactlyOnceWith("blob:1");
  expect(images.addressOf(FILE)).toBe("blob:1");
});

it("asks for few at once and waits when it is told to", async () => {
  ask.mockResolvedValue(
    new Response(null, { status: 429, headers: { "Retry-After": "300" } }),
  );
  for (let n = 0; n < 50; n++) void images.resolve(`file-${n}`);
  await pass(299_000);
  expect(ask.mock.calls.length).toBeLessThanOrEqual(8);
});

it("shows an own image at once and forgets it with the board", async () => {
  ask.mockResolvedValue(Response.json({ fileId: FILE }, { status: 201 }));
  const file = new File(["x"], "a.png", { type: "image/png" });
  expect(await images.store!(file)).toBe(FILE);
  expect(ask).toHaveBeenCalledExactlyOnceWith("/g/link/bilder", {
    method: "POST",
    body: file,
  });
  expect(await images.resolve(FILE)).toBe("blob:1");
  images.forget();
  expect(revoked).toHaveBeenCalledWith("blob:1");
  expect(images.addressOf(FILE)).toBeNull();
});

it("says why an image is not taken", async () => {
  const store = (file: File) => images.store!(file);
  await expect(
    store(new File(["x"], "a.svg", { type: "image/svg+xml" })),
  ).rejects.toThrow("PNG, JPEG, GIF oder WebP");
  const large = new Uint8Array(GUEST_LIMITS.imageBytes + 1);
  await expect(
    store(new File([large], "a.png", { type: "image/png" })),
  ).rejects.toThrow("höchstens 5 MB");
  expect(ask).not.toHaveBeenCalled();
  ask.mockResolvedValue(
    Response.json({ error: "too_many_images" }, { status: 409 }),
  );
  await expect(
    store(new File(["x"], "a.png", { type: "image/png" })),
  ).rejects.toThrow("höchstens 20");
});
