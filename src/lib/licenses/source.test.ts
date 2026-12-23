import { describe, expect, it } from "vitest";
import { sourceLinks } from "./source";

const REPO = "https://github.com/castrowithcee/qatlas-buketz";

describe("sourceLinks", () => {
  it("leads to the repository for an unversioned build", () => {
    expect(sourceLinks("dev", {})).toEqual({
      source: REPO,
      license: `${REPO}/blob/main/LICENSE`,
    });
    expect(sourceLinks("dev", { SOURCE_URL: "  " }).source).toBe(REPO);
  });

  it("leads to the tag of a release, also of a pre-release", () => {
    for (const version of ["1.2.3", "1.2.3-rc.1"]) {
      expect(sourceLinks(version, {})).toEqual({
        source: `${REPO}/tree/v${version}`,
        license: `${REPO}/blob/v${version}/LICENSE`,
      });
    }
  });

  it("takes the address of the operator as it is", () => {
    const env = { SOURCE_URL: "https://git.example.org/fork/tree/mine" };
    expect(sourceLinks("1.2.3", env).source).toBe(env.SOURCE_URL);
  });

  it("refuses anything but a web address without credentials", () => {
    for (const SOURCE_URL of [
      "nonsense",
      "javascript:alert(1)",
      "ftp://example.org/source",
      "https://user:token@example.org/source",
    ]) {
      expect(() => sourceLinks("1.2.3", { SOURCE_URL }), SOURCE_URL).toThrow(
        "SOURCE_URL",
      );
    }
  });
});
