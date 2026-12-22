import { describe, expect, it } from "vitest";
import { formatFieldValue, readFieldValue } from "./field-value";

describe("field values of a form", () => {
  it("reads what each input sends and keeps empty apart from 0 and no", () => {
    expect(readFieldValue("number", [""])).toBeNull();
    expect(readFieldValue("number", ["0"])).toBe(0);
    expect(readFieldValue("checkbox", [""])).toBeNull();
    expect(readFieldValue("checkbox", ["false"])).toBe(false);
    expect(readFieldValue("multi_select", [])).toEqual([]);
    expect(readFieldValue("text", ["a\r\nb"])).toBe("a\nb");
  });

  it("shows values as German text", () => {
    const choices = [{ id: "a", name: "Anton" }];
    expect(formatFieldValue("date", "2026-12-24", [])).toBe("24.12.2026");
    expect(formatFieldValue("number", 1.5, [])).toBe("1,5");
    expect(formatFieldValue("multi_select", ["a"], choices)).toBe("Anton");
    expect(formatFieldValue("checkbox", null, [])).toBeNull();
  });
});
