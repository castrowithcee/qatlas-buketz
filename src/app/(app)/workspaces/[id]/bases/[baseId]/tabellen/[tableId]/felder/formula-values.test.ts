import { describe, expect, it } from "vitest";
import { formulaValueKey } from "@/lib/bases/formula-value-key";
import { UNAVAILABLE } from "@/lib/formulas";
import { readerOf } from "./formula-values";

describe("the reader of the preview", () => {
  it("gives what was sent, and takes what was left out as hidden", async () => {
    const read = readerOf(async () => ({
      timeZone: "Europe/Berlin",
      values: [
        [formulaValueKey("e", "a"), 3],
        [formulaValueKey("e", "empty"), null],
      ],
    }));
    const context = await read("e", []);
    expect(context.timeZone).toBe("Europe/Berlin");
    expect(context.read("e", "a")).toBe(3);
    expect(context.read("e", "empty")).toBeNull();
    expect(context.read("e", "other")).toBe(UNAVAILABLE);
  });

  it("fails without an answer, so that it can be tried again", async () => {
    await expect(readerOf(async () => null)("e", [])).rejects.toThrow();
  });
});
