import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { Endpoint } from "./contract";
import { endpoints } from "./endpoints";
import { buildOpenApiDocument } from "./openapi";
import { formatParam } from "./query";
import { collectEndpoints } from "./registry";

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
    expect(doc.info.description).toContain('"requests" 600 per minute');
    const search = doc.paths["/api/v1/search"]!.get as { description?: string };
    expect(search.description).toContain('the limit "search"');
    for (const path of ["/api/v1/me", "/api/v1/workspaces"].map(
      (name) => doc.paths[name]!,
    )) {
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

  it("says which answers are only sent when they changed", () => {
    const { parameters, responses } = doc.paths["/api/v1/me/instructions"]!.get;
    expect(parameters!.map(({ name }) => name)).toContain("If-None-Match");
    expect(responses).toHaveProperty("304");
  });

  it("derives the list parameters from the validation schema", () => {
    const parameters = doc.paths["/api/v1/workspaces"]!.get.parameters!;
    expect(parameters.map((p) => [p.name, p.required])).toEqual([
      ["limit", false],
      ["cursor", false],
      ["fields", false],
      ["format", false],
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

describe("lists", () => {
  it("all offer TOON, like summaries and nothing else", () => {
    for (const { method, path, query, responses } of endpoints) {
      const success = responses[200];
      const isList =
        path.endsWith("/entries/summary") ||
        path.endsWith("/chart") ||
        (success instanceof z.ZodObject && "nextCursor" in success.shape);
      expect(query?.shape.format === formatParam, path).toBe(isList);
      if (method !== "GET") continue;
      const content = (
        doc.paths[path]!.get.responses["200"] as { content: object }
      ).content;
      expect(Object.keys(content), path).toEqual(
        isList
          ? ["application/json", "text/toon"]
          : success === "binary"
            ? ["application/octet-stream"]
            : success === "events"
              ? ["text/event-stream"]
              : success === "page"
                ? ["text/markdown", "text/html", "application/json"]
                : success === "svg"
                  ? ["image/svg+xml"]
                  : ["application/json"],
      );
    }
  });
});

const probe: Endpoint = {
  method: "POST",
  path: "/api/v1/things/{thingId}/parts",
  summary: "Probe",
  description: "Only exists in this test.",
  params: z.object({ thingId: z.uuid() }),
  query: z.strictObject({ dry: z.string().optional() }),
  body: z.strictObject({ name: z.string().max(5), size: z.int().default(1) }),
  responses: { 201: z.object({ id: z.uuid() }) },
  versioned: true,
};
const remove: Endpoint = {
  method: "DELETE",
  path: probe.path,
  summary: "Probe",
  description: "Only exists in this test.",
  params: probe.params,
  responses: { 204: null },
};

describe("writing endpoints", () => {
  const { paths, components } = buildOpenApiDocument([
    probe,
    remove,
  ]) as unknown as {
    paths: Record<string, Record<string, Record<string, unknown>>>;
    components: { responses: object };
  };
  const path = paths[probe.path]!;

  it("describes path parameters, body and status codes", () => {
    expect(Object.keys(path)).toEqual(["post", "delete"]);
    expect(path.post!.parameters).toMatchObject([
      {
        name: "thingId",
        in: "path",
        required: true,
        schema: { type: "string", format: "uuid" },
      },
      { name: "dry", in: "query", required: false },
      { name: "Idempotency-Key", in: "header", required: true },
      { name: "If-Match", in: "header", required: false },
    ]);
    expect(path.post!.requestBody).toMatchObject({
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: {
              name: { type: "string", maxLength: 5 },
              size: { type: "integer", default: 1 },
            },
            required: ["name"],
            additionalProperties: false,
          },
        },
      },
    });
    const responses = path.post!.responses as Record<string, { $ref?: string }>;
    expect(Object.keys(responses)).toEqual([
      "201",
      "400",
      "401",
      "403",
      "404",
      "409",
      "422",
      "429",
    ]);
    expect(responses["201"]).toHaveProperty(["content", "application/json"]);
    for (const { $ref } of Object.values(responses)) {
      if ($ref) {
        expect(components.responses).toHaveProperty($ref.split("/").pop()!);
      }
    }
  });

  it("describes a file as the body", () => {
    const doc = buildOpenApiDocument([
      { ...probe, query: undefined, body: "binary" },
    ]) as unknown as { paths: typeof paths };
    const { requestBody, parameters } = doc.paths[probe.path]!.post!;
    expect(requestBody).toEqual({
      required: true,
      content: { "application/octet-stream": {} },
    });
    expect(parameters).toMatchObject([
      { name: "thingId" },
      { name: "Idempotency-Key", required: true },
      { name: "If-Match", required: true },
    ]);
  });

  it("describes an answer without a body", () => {
    expect(path.delete).not.toHaveProperty("requestBody");
    expect((path.delete!.responses as Record<string, object>)["204"]).toEqual({
      description: "Success",
    });
  });
});

describe("collectEndpoints", () => {
  it("joins areas and allows several methods on one path", () => {
    expect(collectEndpoints([[probe], [], [remove]])).toEqual([probe, remove]);
  });

  it("refuses the same method and path in two areas", () => {
    expect(() => collectEndpoints([[probe], [probe]])).toThrow(
      "Duplicate endpoint: POST",
    );
    const renamed = {
      ...probe,
      path: "/api/v1/things/{id}/parts",
      params: z.object({ id: z.uuid() }),
    };
    expect(() => collectEndpoints([[probe], [renamed]])).toThrow(
      "Duplicate endpoint: POST",
    );
  });

  it("refuses path parameters without a schema", () => {
    expect(() => collectEndpoints([[{ ...probe, params: undefined }]])).toThrow(
      "Path parameters do not match",
    );
  });
});
