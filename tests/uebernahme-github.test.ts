import { describe, expect, it } from "vitest";
import { importFormatSchema } from "@/lib/import/format";
import expected from "./data/uebernahme-github/expected-import.json";

describe("the example of docs/import-github.md", () => {
  it("is a file of the import format", () => {
    expect(importFormatSchema.safeParse(expected).error).toBeUndefined();
  });
});
