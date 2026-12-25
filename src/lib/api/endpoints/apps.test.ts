import Ajv2020 from "ajv/dist/2020";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { buildOpenApiDocument } from "../openapi";

// Agents build apps by the description alone, so it has to tell what the format takes and what it refuses.
type Schema = { schema: { properties: { document: object } } };
const { paths } = buildOpenApiDocument() as unknown as {
  paths: Record<
    string,
    { put: { requestBody: { content: { "application/json": Schema } } } }
  >;
};
const { document: schema } =
  paths["/api/v1/bases/{baseId}/apps/{appId}/draft"]!.put.requestBody.content[
    "application/json"
  ].schema.properties;
const isValid = new Ajv2020({ strict: false, validateFormats: false }).compile(
  schema,
);
const stored = () =>
  JSON.parse(readFileSync("tests/compat/apps/v1.json", "utf8")).app;

it("the description of a document takes what is stored", () => {
  expect(isValid(stored()), JSON.stringify(isValid.errors)).toBe(true);
});

it("names every kind of block and refuses what the format does not know", () => {
  const text = JSON.stringify(schema);
  for (const type of ["text", "field", "linked", "view", "form", "button"]) {
    expect(text).toContain(`"const":"${type}"`);
  }
  expect(isValid({ ...stored(), theme: "dark" })).toBe(false);
  expect(isValid({ version: 1, pages: [{ kind: "chart" }] })).toBe(false);
});
