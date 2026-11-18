import { describe, expect, it } from "vitest";
import { API_RATE_LIMIT } from "./endpoints";
import { buildOpenApiDocument } from "./openapi";

type Doc = {
  openapi: string;
  info: { description: string };
  security: object[];
  paths: Record<
    string,
    {
      get: {
        parameters?: { name: string; required: boolean }[];
        responses: Record<string, object>;
      };
    }
  >;
  components: {
    securitySchemes: Record<string, object>;
    schemas: { Error: { properties: { error: { required: string[] } } } };
    responses: { RateLimited: { headers: Record<string, object> } };
  };
};
const doc = buildOpenApiDocument() as unknown as Doc;

describe("OpenAPI document", () => {
  it("describes both endpoints, errors, authentication and the limit", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining(["/api/v1/me", "/api/v1/workspaces"]),
    );
    expect(Object.keys(doc.components.securitySchemes)).toEqual([
      "bearerAuth",
      "sessionCookie",
    ]);
    expect(doc.security).toHaveLength(2);
    expect(doc.components.schemas.Error.properties.error.required).toEqual([
      "code",
      "message",
      "next",
    ]);
    expect(doc.components.responses.RateLimited.headers).toHaveProperty(
      "Retry-After",
    );
    expect(doc.info.description).toContain(
      `${API_RATE_LIMIT.max} requests per ${API_RATE_LIMIT.window} seconds`,
    );
    for (const path of Object.values(doc.paths)) {
      expect(Object.keys(path.get.responses)).toEqual([
        "200",
        "400",
        "401",
        "403",
        "404",
        "429",
      ]);
    }
  });

  it("derives the list parameters from the validation schema", () => {
    const parameters = doc.paths["/api/v1/workspaces"]!.get.parameters!;
    expect(parameters.map((p) => [p.name, p.required])).toEqual([
      ["limit", false],
      ["cursor", false],
      ["fields", false],
    ]);
    const limit = parameters[0] as unknown as {
      schema: Record<string, unknown>;
    };
    expect(limit.schema).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 100,
      default: 25,
    });
  });
});
