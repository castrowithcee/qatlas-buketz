import { describe, expect, it } from "vitest";
import { parseElement } from "./element";
import { shape } from "./test-board";

const reasonOf = (input: unknown) => {
  const result = parseElement(input);
  return result.ok ? "ok" : result.reason;
};
const element = (set: object) => ({ ...shape("a", "a0"), ...set });

describe("parseElement", () => {
  it("keeps unknown fields and types and drops what only an editor needs", () => {
    const result = parseElement(
      element({
        type: "hologram",
        rays: [1],
        version: 3,
        boundElements: [],
        fileId: "0f0e0d0c-0b0a-4908-8706-050403020100",
        status: "saved",
      }),
    );
    expect(result).toEqual({
      ok: true,
      element: { ...shape("a", "a0"), type: "hologram", rays: [1] },
    });
  });

  it("removes links with another address than a page allows", () => {
    for (const link of [
      "javascript:alert(1)",
      "java\nscript:x",
      "//host/a",
      "data:text/html,x",
      7,
    ]) {
      expect(parseElement(element({ link }))).toMatchObject({
        element: { link: null },
      });
    }
    for (const link of [
      "https://example.com",
      "mailto:a@example.com",
      "/p/1",
    ]) {
      expect(parseElement(element({ link }))).toMatchObject({
        element: { link },
      });
    }
  });

  it("rejects hostile input", () => {
    let deep: unknown = 1;
    for (let n = 0; n < 100; n++) deep = [deep];
    expect(reasonOf(element({ x: NaN }))).toBe("number");
    expect(reasonOf(element({ x: 1e12 }))).toBe("x");
    expect(reasonOf(element({ points: [[0, "1"]] }))).toBe("points");
    expect(reasonOf(element({ u: deep }))).toBe("too_deep");
    expect(reasonOf(element({ u: "x".repeat(300_000) }))).toBe(
      "element_too_large",
    );
    expect(reasonOf(element({ id: "a b" }))).toBe("id");
    expect(reasonOf(element({ id: "__proto__" }))).toBe("id");
    expect(reasonOf(element({ id: "a".repeat(65) }))).toBe("id");
    for (const key of ["__proto__", "constructor", "prototype"]) {
      const input = JSON.parse(`{"id":"a","type":"x","u":{"${key}":1}}`);
      expect(reasonOf(input)).toBe("forbidden_key");
    }
    expect(reasonOf(element({ customData: { file: "../x" } }))).toBe(
      "customData",
    );
    expect(reasonOf(element({ u: "data:image/png;base64,AAAA" }))).toBe(
      "embedded_data",
    );
    expect(reasonOf(element({ type: "text", text: "data: a, b" }))).toBe("ok");
    expect(reasonOf([])).toBe("not_an_object");
  });
});
