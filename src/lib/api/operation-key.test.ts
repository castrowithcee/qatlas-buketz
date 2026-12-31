import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { endpoints } from "./endpoints";
import { buildOpenApiDocument } from "./openapi";
import { OPERATION_HEADER, withRequestedOperation } from "./operation-key";

const accountId = randomUUID();
const tokenId = randomUUID();
const named = (key: string | null, actor: object = { accountId }) =>
  withRequestedOperation(
    new Request("https://qatlas-one.test/", {
      headers: key === null ? {} : { [OPERATION_HEADER]: key },
    }),
    { via: "session", actor: { accountId, ...actor } },
  ).actor;

describe("withRequestedOperation", () => {
  it("names the same operation for a key, and another one for another account, token or key", () => {
    expect(named(null)).toEqual({ accountId });
    const { operationId } = named("lauf-7");
    expect(operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(named("lauf-7").operationId).toBe(operationId);
    const others = [
      named("lauf-8"),
      named("lauf-7", { tokenId }),
      named("lauf-7", { accountId: tokenId }),
    ].map((actor) => actor.operationId);
    expect(new Set([operationId, ...others]).size).toBe(4);
  });

  it("refuses what is no key", () => {
    for (const key of ["", "a b", "x".repeat(201)]) {
      expect(() => named(key), key).toThrow(OPERATION_HEADER);
    }
    expect(named("x".repeat(200)).operationId).toBeDefined();
  });
});

describe("the endpoints", () => {
  it("take the key wherever entries of a base are written, and say so", () => {
    const writes = endpoints.filter(
      ({ method, path, storesNothing }) =>
        method !== "GET" &&
        !storesNothing &&
        /\/tables\/\{tableId\}\/entries(\/|$)/.test(path) &&
        !/\/(comments|watch|buttons|preview)(\/|$)/.test(path),
    );
    expect(writes.length).toBeGreaterThan(8);
    expect(
      writes.filter(({ operationKey }) => !operationKey).map((it) => it.path),
    ).toEqual([]);
    const doc = buildOpenApiDocument() as {
      paths: Record<string, Record<string, { parameters?: object[] }>>;
    };
    for (const { path, method } of [
      ...writes,
      { path: "/api/v1/batch", method: "POST" },
    ]) {
      expect(
        doc.paths[path]![method.toLowerCase()]!.parameters,
        path,
      ).toContainEqual(
        expect.objectContaining({ name: OPERATION_HEADER, required: false }),
      );
    }
  });
});
