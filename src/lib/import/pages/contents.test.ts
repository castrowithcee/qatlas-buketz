import { expect, it, vi } from "vitest";
import { StorageLimitError } from "@/lib/db/storage-limit";
import { discardKeys, registerContents } from "@/lib/files";
import { writeContents } from "../archive";
import { storeContents } from "./contents";
import { whileCurrent } from "./job";

vi.mock("@/lib/files", () => ({
  discardKeys: vi.fn(),
  registerContents: vi.fn(async () => ["key"]),
}));
vi.mock("../archive", () => ({
  writeContents: vi.fn(async () => [
    { storageKey: "key", size: 3, sha256: "0" },
  ]),
}));
vi.mock("./job", () => ({ whileCurrent: vi.fn() }));
vi.mock("./upload", () => ({ selectUploadPlace: vi.fn(async () => ({})) }));

const job = { actor: { accountId: "a" }, importId: "i", version: 1 };
const added = [{ path: "a.png", content: new Uint8Array(3) }];

it("takes back what it has written when the workspace takes no more", async () => {
  const query = vi.fn(async () => {
    throw new StorageLimitError();
  });
  vi.mocked(whileCurrent).mockImplementation((_job, run) =>
    run({ query } as never, {} as never),
  );
  await expect(storeContents(job, added, new Map())).rejects.toBeInstanceOf(
    StorageLimitError,
  );
  expect(registerContents).toHaveBeenCalledWith(
    expect.anything(),
    job.actor,
    {},
    [3],
  );
  expect(writeContents).toHaveBeenCalled();
  expect(discardKeys).toHaveBeenCalledExactlyOnceWith(job.actor, ["key"]);
});
