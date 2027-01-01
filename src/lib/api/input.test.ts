import { describe, expect, it } from "vitest";
import { z } from "zod";
import { appGrantCreationSchema } from "./endpoints/app-access";
import {
  taskCountQuerySchema,
  taskListQuerySchema,
} from "./endpoints/aufgaben";
import { baseAutomationCreationSchema } from "./endpoints/base-automations";
import { baseEntryListQuerySchema } from "./endpoints/base-entry-query";
import { ApiError } from "./errors";
import { parseBody, parseInput, requestedVersion } from "./input";

const request = (body: string, headers = {}) =>
  new Request("http://app.test/", { method: "PATCH", body, headers });

describe("parseBody", () => {
  const schema = z.strictObject({ name: z.string().optional() });

  it("returns the body and names what is wrong with it", async () => {
    expect(await parseBody(schema, request('{"name":"x"}'))).toEqual({
      name: "x",
    });
    for (const [body, field] of [
      ["", undefined],
      ["{", undefined],
      ["[]", undefined],
      ['{"name":1}', "name"],
      ['{"nope":1}', "nope"],
    ] as const) {
      await expect(
        parseBody(schema, request(body)),
        body,
      ).rejects.toMatchObject({
        init: { status: 400, code: "invalid_request", field },
      });
    }
  });
});

describe("the message", () => {
  const ID = "11111111-1111-4111-8111-111111111111";
  const refusal = (schema: z.ZodType, input: unknown) => {
    try {
      parseInput(schema, input, "field");
    } catch (error) {
      if (error instanceof ApiError) return error.init;
      throw error;
    }
    throw new Error("did not fail");
  };
  const filter = (value: unknown) =>
    refusal(baseEntryListQuerySchema, { filter: JSON.stringify(value) });

  it("names every value and form that a parameter takes", () => {
    for (const sort of ["title", `customFields.${"-".repeat(36)}`]) {
      expect(refusal(taskListQuerySchema, { sort })).toMatchObject({
        ...{ status: 400, code: "invalid_request", field: "sort" },
        message:
          "Invalid 'sort': Expected createdAt, updatedAt, priority, deadline, position or customFields.<fieldId>.",
      });
    }
    expect(refusal(taskListQuerySchema, { assignee: "x" }).message).toBe(
      "Invalid 'assignee.0': Expected me, none or a UUID.",
    );
    expect(refusal(taskListQuerySchema, { order: "up" }).message).toContain(
      '"asc"|"desc"',
    );
  });

  it("tells that a parameter is missing, and what it takes", () => {
    expect(refusal(taskCountQuerySchema, {})).toMatchObject({
      field: "groupBy",
      message:
        "Invalid 'groupBy': It is missing. Expected section, status, assignee, agent, priority, type or customFields.<fieldId>.",
    });
  });

  it("names the wrong part of a filter", () => {
    const condition = { fieldId: ID, comparison: "eq", values: [1] };
    const of = (change: object) =>
      filter({ match: "any", conditions: [{ ...condition, ...change }] });
    expect(of({ comparison: undefined })).toMatchObject({
      field: "filter.conditions.0",
      message: expect.stringContaining(
        "'comparison': It is missing. Expected eq, ne, lt, lte, gt, gte or contains.",
      ),
    });
    expect(of({ values: 1 }).message).toContain("'values': Invalid input: exp");
    expect(of({ values: [{}] }).message).toContain(
      "'values.0': Expected a string, a number, a boolean or null.",
    );
    expect(filter({ name: 1 }).message).toContain("Invalid UUID");
    expect(
      refusal(taskListQuerySchema, {
        customFields: JSON.stringify({ [ID]: {} }),
      }).message,
    ).toContain("Expected a string, a number, a boolean, null or a list.");
  });

  it("names what is wrong with the closest form of a body", () => {
    const message = (body: unknown) =>
      refusal(appGrantCreationSchema, body).message;
    expect(message({ accountId: ID })).toBe(
      "'level': It is missing. Expected view or edit.",
    );
    expect(message({ accountId: ID, level: "edit", role: 1 })).toBe(
      "Unknown field 'role'.",
    );
    expect(message({ level: "edit" })).toMatch(
      /'accountId'.* Or 'groupId'.* Or 'email'/,
    );
    const variants = z.strictObject({
      value: z.union([
        z.strictObject({ kind: z.literal("count") }),
        z.strictObject({ kind: z.enum(["sum", "average"]), of: z.uuid() }),
      ]),
    });
    for (const [value, missing] of [
      [{}, "It is missing. "],
      [{ kind: "x" }, ""],
      [{ kind: "x", of: ID }, ""],
    ] as const) {
      expect(refusal(variants, { value }).message).toBe(
        `Invalid 'value': 'kind': ${missing}Expected count, sum or average.`,
      );
    }
    expect(refusal(variants, { value: { kind: "sum" } })).toMatchObject({
      field: "value",
      message: "Invalid 'value': 'of': It is missing. Expected a UUID.",
    });
  });

  it("names the actions of an automation, and no rule of a text as its form", () => {
    const { action } = baseAutomationCreationSchema.shape;
    for (const input of [{}, { type: "x" }]) {
      const { message } = refusal(action, input);
      for (const type of ["set_field", "create_task", "notify", "call_webhook"])
        expect(message).toContain(type);
    }
    const text = z.string().refine((it) => it !== "", "Without a gap.");
    expect(refusal(z.object({ text }), {}).message).toBe(
      "Invalid 'text': It is missing. Expected a string.",
    );
  });

  it("never repeats a value of the input", () => {
    const secret = "s3cr3t";
    for (const [schema, input] of [
      [taskListQuerySchema, { sort: secret }],
      [taskListQuerySchema, { order: secret }],
      [appGrantCreationSchema, { accountId: secret, level: secret }],
      [appGrantCreationSchema, secret],
      [z.union([z.uuid(), z.number()]), secret],
    ] as const) {
      expect(refusal(schema, input).message).not.toContain(secret);
    }
  });
});

describe("requestedVersion", () => {
  const version = (header: string | null, body?: number) =>
    requestedVersion(
      request("{}", header === null ? {} : { "If-Match": header }),
      body,
    );

  it("takes the body or If-Match", () => {
    expect(version(null, 3)).toBe(3);
    expect(version("3")).toBe(3);
    expect(version('"3"')).toBe(3);
    expect(version('"3"', 3)).toBe(3);
  });

  it("refuses a missing, malformed or contradicting version", () => {
    for (const call of [
      () => version(null),
      () => version("*"),
      () => version('W/"3"'),
      () => version('"3'),
      () => version('"3"', 4),
    ]) {
      expect(call).toThrow(
        expect.objectContaining({
          init: expect.objectContaining({ status: 400 }),
        }),
      );
    }
  });
});
