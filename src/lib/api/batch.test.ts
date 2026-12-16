import { describe, expect, it } from "vitest";
import { findBatchable } from "./batch";
import { endpoints } from "./endpoints";
import { batchSchema } from "./endpoints/plattform";

const ID = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";

describe("findBatchable", () => {
  const find = (method: string, path: string) =>
    findBatchable(endpoints, method, path);

  it("finds a registered operation with its parameters", () => {
    expect(find("PATCH", `/api/v1/tasks/${ID}`)).toMatchObject({
      endpoint: { path: "/api/v1/tasks/{taskId}", method: "PATCH" },
      params: { taskId: ID },
    });
    expect(find("POST", `/api/v1/projects/${ID}/tasks`)?.params).toEqual({
      projectId: ID,
    });
  });

  it("finds nothing else", () => {
    for (const [method, path] of [
      ["DELETE", `/api/v1/tasks/${ID}`],
      ["PATCH", `/api/v1/projects/${ID}`],
      ["PATCH", "/api/v1/tasks/"],
      ["PATCH", `/api/v1/tasks/${ID}/`],
      ["PATCH", `//evil.test/api/v1/tasks/${ID}`],
      ["PATCH", `/api/v1/x/../tasks/${ID}`],
      ["POST", "/api/v1/batch"],
    ] as const) {
      expect(find(method, path), `${method} ${path}`).toBeNull();
    }
  });
});

describe("registration", () => {
  it("names only writes whose route a batch may run", async () => {
    const registered = endpoints.filter(({ batch }) => batch);
    expect(registered.length).toBeGreaterThan(0);
    for (const { method, path, batch } of registered) {
      expect(method, path).not.toBe("GET");
      expect((await batch!()).inner.options, path).toEqual({ access: "any" });
    }
  });
});

describe("batchSchema", () => {
  const operation = { method: "PATCH", path: "/x" };
  const accepts = (operations: object[]) =>
    batchSchema.safeParse({ operations }).success;

  it("takes up to 100 operations, those in groups included", () => {
    const list = (length: number) => Array.from({ length }, () => operation);
    expect(accepts(list(100))).toBe(true);
    expect(accepts(list(101))).toBe(false);
    expect(accepts([...list(50), { atomic: true, operations: list(50) }])).toBe(
      true,
    );
    expect(accepts([...list(51), { atomic: true, operations: list(50) }])).toBe(
      false,
    );
    expect(accepts([])).toBe(false);
    expect(accepts([{ atomic: false, operations: [operation] }])).toBe(false);
  });
});
