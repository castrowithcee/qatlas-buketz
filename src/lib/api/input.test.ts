import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseBody, requestedVersion } from "./input";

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
