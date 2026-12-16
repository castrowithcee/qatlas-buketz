import { describe, expect, it } from "vitest";
import { handlers } from "./handlers";
import { collectHandlers } from "./registry";

const job = async () => {};

describe("job handlers", () => {
  it("registers the handlers of the areas", () => {
    expect(handlers).toHaveProperty("noop");
  });

  it("refuses a job type registered by two areas", () => {
    expect(Object.keys(collectHandlers([{ a: job }, {}, { b: job }]))).toEqual([
      "a",
      "b",
    ]);
    expect(() => collectHandlers([{ a: job }, { a: job }])).toThrow(
      "Duplicate job type: a",
    );
  });
});
