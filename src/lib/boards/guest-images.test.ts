import { beforeEach, expect, it, vi } from "vitest";
import { StorageLimitError } from "@/lib/db/storage-limit";
import { writePublic } from "@/lib/shares/public-access";
import { storeGuestImage } from "./guest-images";

const storage = vi.hoisted(() => ({ write: vi.fn(), delete: vi.fn() }));
vi.mock("@/lib/shares/public-access", () => ({
  readPublic: vi.fn(),
  writePublic: vi.fn(),
}));
vi.mock("@/lib/storage", async (original) => ({
  ...(await original<typeof import("@/lib/storage")>()),
  getStorage: () => storage,
}));

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const refused = { status: "images_not_accepted" };
const begins = () =>
  vi
    .mocked(writePublic)
    .mockImplementationOnce((run) =>
      run({ query: async () => ({ rows: [{ status: "begun" }] }) } as never),
    );

beforeEach(() => {
  vi.resetAllMocks();
  storage.write.mockResolvedValue({ size: PNG.length, sha256: "0".repeat(64) });
});

it("tells a guest only that no images are accepted", async () => {
  vi.mocked(writePublic).mockRejectedValueOnce(new StorageLimitError());
  expect(await storeGuestImage("s", PNG)).toEqual(refused);
  expect(storage.write).not.toHaveBeenCalled();
});

it("leaves nothing in the storage when others were faster", async () => {
  begins();
  vi.mocked(writePublic).mockRejectedValueOnce(new StorageLimitError());
  expect(await storeGuestImage("s", PNG)).toEqual(refused);
  expect(storage.delete).toHaveBeenCalledExactlyOnceWith(
    storage.write.mock.calls[0]![0],
  );
});

it("hides no other fault", async () => {
  begins();
  const fault = new Error("fault");
  vi.mocked(writePublic).mockRejectedValueOnce(fault);
  await expect(storeGuestImage("s", PNG)).rejects.toBe(fault);
  expect(storage.delete).not.toHaveBeenCalled();
});
