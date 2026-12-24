import { describe, expect, it } from "vitest";
import { changeField, createField } from ".";

// Both refuse before they reach the database.
const actor = { accountId: "a" } as Parameters<typeof createField>[0];
const long = "x".repeat(2001);

describe("the description of a field", () => {
  it.each([long, "a\0b"])(
    "is refused when it cannot be stored",
    async (bad) => {
      const input = { name: "A", type: "text", projectId: null } as const;
      expect(
        await createField(actor, "w", { ...input, description: bad }),
      ).toEqual({ status: "invalid_description" });
      expect(
        await changeField(actor, "w", "f", { version: 1, description: bad }),
      ).toEqual({ status: "invalid_description" });
    },
  );
});
