import { describe, expect, it } from "vitest";
import { MAX_BASE_ENTRIES } from "@/lib/import/bases/rules";
import { MAX_INPUT_BYTES } from "@/lib/reader/protocol";
import { isBeyondImport } from "./base-limits";

const small = { entries: 1, tables: 1, files: 1, bytes: 1, largest: 1 };

describe("isBeyondImport", () => {
  it("accepts what is at the limits", () => {
    expect(
      isBeyondImport({
        ...small,
        entries: MAX_BASE_ENTRIES,
        bytes: MAX_INPUT_BYTES,
      }),
    ).toBe(false);
  });

  it.each([
    { entries: MAX_BASE_ENTRIES + 1 },
    { bytes: MAX_INPUT_BYTES + 1 },
    { largest: 65 * 1024 * 1024 },
    { files: 10_000 },
  ])("rejects %o", (over) => {
    expect(isBeyondImport({ ...small, ...over })).toBe(true);
  });
});
