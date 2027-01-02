import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SAID, shownSchema } from "./schema";

const shownOf = (input: z.ZodType) =>
  (shownSchema(z.strictObject({ input })).properties as { input: unknown })
    .input;

describe("what is shown of an input", () => {
  it("leaves out what only refuses a wrong one", () => {
    expect(shownOf(z.uuid())).toEqual({ type: "string", format: "uuid" });
    expect(shownOf(z.int().min(1))).toEqual({ type: "integer", minimum: 1 });
    expect(shownOf(z.string().regex(/^a+$/).max(9))).toEqual({
      type: "string",
      maxLength: 9,
    });
  });

  it("joins choices that say the same", () => {
    expect(shownOf(z.union([z.uuid(), z.string().regex(/^A-1$/)]))).toEqual({
      type: "string",
    });
    expect(
      shownOf(z.union([z.literal("me"), z.uuid()]).nullable()),
    ).toMatchObject({
      anyOf: [
        { type: "string", const: "me" },
        { type: "string", format: "uuid" },
        { type: "null" },
      ],
    });
    expect(shownOf(z.union([z.string(), z.number()]).nullable())).toEqual({
      type: ["string", "number", "null"],
    });
  });

  it("gives the type alone with a description that says the rest", () => {
    const day = z
      .union([z.object({ date: z.string() }), z.object({ at: z.string() })])
      .nullable();
    expect(shownOf(day.meta({ description: "A day.", ...SAID }))).toEqual({
      description: "A day.",
      type: ["object", "null"],
    });
  });

  it("keeps inputs that are called like a part of the schema", () => {
    const input = z.strictObject({ pattern: z.string(), maximum: z.int() });
    expect(shownSchema(input)).toEqual({
      type: "object",
      properties: { pattern: { type: "string" }, maximum: { type: "integer" } },
      required: ["pattern", "maximum"],
      additionalProperties: false,
    });
  });
});
