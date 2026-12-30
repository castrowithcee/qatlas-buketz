import { describe, expect, it } from "vitest";
import { baseNameIn, detectFormat, stemOf } from "./detect";

describe("detectFormat", () => {
  it("goes by the ending, else by the content", () => {
    expect(detectFormat("a.json", "x")).toBe("qatlas-one-base");
    expect(detectFormat("a.CSV", "{")).toBe("csv");
    expect(detectFormat("a", '\uFEFF \n{"format"')).toBe("qatlas-one-base");
    expect(detectFormat("a.txt", "Name;Ort")).toBe("csv");
  });

  it("takes a ZIP as the archive of a base", () => {
    expect(detectFormat("a.zip", "")).toBe("qatlas-one-base");
    expect(detectFormat("a", "PK\u0003\u0004")).toBe("qatlas-one-base");
  });
});

describe("the names of a file", () => {
  it("drops the ending", () => {
    expect(stemOf("Lager 2024.csv")).toBe("Lager 2024");
    expect(stemOf(".csv")).toBe(".csv");
  });

  it("reads the name of the base", () => {
    expect(baseNameIn('{"base":{"name":" Lager "}}')).toBe("Lager");
    expect(baseNameIn('{"base":{}}')).toBeNull();
    expect(baseNameIn("{")).toBeNull();
  });
});
