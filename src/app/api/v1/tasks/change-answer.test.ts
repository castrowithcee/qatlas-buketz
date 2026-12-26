import { describe, expect, it } from "vitest";
import { taskChangeSchema } from "@/lib/api/endpoints/aufgaben";
import { ApiError, errorBody } from "@/lib/api/errors";
import type { StoreTaskResult } from "@/lib/tasks";
import { answerChange } from "./change-answer";

function refusal(result: StoreTaskResult) {
  try {
    answerChange(result, "No.");
  } catch (error) {
    const { init } = error as ApiError;
    return { status: init.status, ...errorBody(init).error };
  }
  throw new Error("Not refused");
}

describe("the answer to a change of a task", () => {
  const current = { description: "now", descriptionRevision: 7 };

  it("carries the current description when it cannot be joined", () => {
    for (const status of ["block_conflict", "revision_expired"] as const) {
      expect(refusal({ status, current })).toMatchObject({
        status: 409,
        code: status,
        current,
      });
    }
    expect(
      refusal({ status: "version_conflict", currentVersion: 2, current }),
    ).toMatchObject({ code: "version_conflict", currentVersion: 2, current });
  });

  it("leaves it out of any other version conflict", () => {
    expect(
      refusal({ status: "version_conflict", currentVersion: 2 }),
    ).not.toHaveProperty("current");
  });
});

describe("the body of a change", () => {
  const accepts = (body: object) => taskChangeSchema.safeParse(body).success;

  it("takes a description with and without its revision", () => {
    expect(accepts({ description: "", descriptionRevision: 0 })).toBe(true);
    expect(accepts({ description: "", version: 1 })).toBe(true);
    expect(accepts({ descriptionRevision: 0, version: 1 })).toBe(false);
    expect(accepts({ descriptionRevision: 0, title: "T" })).toBe(false);
    expect(accepts({ version: 1 })).toBe(false);
  });
});
