import { describe, expect, it } from "vitest";
import {
  baseEntryBatchChangeSchema,
  baseEntryChangeSchema,
  onlyDescribes,
  toEntryChange,
} from "@/lib/api/endpoints/base-entries";
import { errorBody } from "@/lib/api/errors";
import { baseEntryRefusal } from "./answer";

describe("the answer to a refused description of an entry", () => {
  it("carries the current one", () => {
    const current = { description: "now", descriptionRevision: 7 };
    const { init } = baseEntryRefusal({
      status: "description_conflict",
      current,
    });
    expect({ status: init.status, ...errorBody(init).error }).toMatchObject({
      status: 409,
      code: "block_conflict",
      field: "description",
      current,
    });
  });
});

describe("the body of a change of an entry", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const description = { description: "", descriptionRevision: 0 };
  const accepts = (body: object) => [
    baseEntryChangeSchema.safeParse(body).success,
    baseEntryBatchChangeSchema.safeParse({ id, ...body }).success,
  ];

  it("takes a description only with its revision, and then without a version", () => {
    const both = [true, true];
    const neither = [false, false];
    expect(accepts(description)).toEqual(both);
    expect(accepts({ ...description, version: 1, values: {} })).toEqual(both);
    expect(accepts({ description: "", version: 1 })).toEqual(neither);
    expect(accepts({ descriptionRevision: 0, version: 1 })).toEqual(neither);
    expect(accepts({ descriptionRevision: 0, version: 1, values: {} })).toEqual(
      neither,
    );
    expect(accepts({ version: 1 })).toEqual(neither);
    // The version of a single change can also come as If-Match, which its route looks at.
    expect(accepts({ ...description, values: {} })).toEqual([true, false]);
    expect(onlyDescribes({ id, ...description, version: 1 } as object)).toBe(
      true,
    );
    expect(onlyDescribes({ ...description, values: {} } as object)).toBe(false);
  });

  it("hands the text on with its revision", () => {
    const change = { version: 1, values: {} };
    expect(toEntryChange({ ...change, ...description })).toEqual({
      ...change,
      description: { text: "", revision: 0 },
    });
    expect(toEntryChange(change as object)).toEqual(change);
  });
});
