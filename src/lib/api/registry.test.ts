import { describe, expect, it } from "vitest";
import { endpoints } from "./endpoints";
import { findEndpoint } from "./registry";

const ID = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const ENTRIES = `/api/v1/bases/${ID}/tables/${ID}/entries`;

describe("findEndpoint", () => {
  it("prefers a fixed part of the path to a parameter", () => {
    expect(
      findEndpoint(endpoints, "GET", `${ENTRIES}/summary`)?.endpoint.path,
    ).toMatch(/\/entries\/summary$/);
    expect(findEndpoint(endpoints, "GET", `${ENTRIES}/${ID}`)).toMatchObject({
      endpoint: { path: expect.stringMatching(/\/entries\/\{entryId\}$/) },
      params: { baseId: ID, tableId: ID, entryId: ID },
    });
  });

  it("knows nothing about other paths and methods", () => {
    expect(findEndpoint(endpoints, "GET", "/api/v1/none")).toBeNull();
    expect(findEndpoint(endpoints, "PUT", "/api/v1/me")).toBeNull();
  });
});
