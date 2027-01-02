import { describe, expect, it } from "vitest";
import {
  AREAS_SHOWN_COOKIE,
  devicePrefs,
  lastWorkspace,
  SIDEBAR_WIDTH_COOKIE,
} from "./device-prefs";

const width = (value: string | undefined) =>
  devicePrefs((name) => (name === SIDEBAR_WIDTH_COOKIE ? value : undefined))
    .width;

describe("devicePrefs", () => {
  it("bounds a width from a cookie and ignores anything else", () => {
    expect(width("300")).toBe(300);
    expect(width("9999")).toBe(480);
    expect(width("1")).toBe(208);
    for (const value of [undefined, "", "-5", "1e9", "300px", "99999"]) {
      expect(width(value), value).toBe(264);
    }
  });

  it("takes a number of areas and nothing else", () => {
    const shown = (value: string | undefined) =>
      devicePrefs((name) => (name === AREAS_SHOWN_COOKIE ? value : undefined))
        .areasShown;
    expect(shown("3")).toBe(3);
    for (const value of [undefined, "", "-1", "1.5", "viele", "1000"]) {
      expect(shown(value), value).toBeNull();
    }
  });

  it("takes the remembered workspace only if the account has it", () => {
    const own = [{ id: "a" }, { id: "b" }];
    expect(lastWorkspace(own, "b")).toBe(own[1]);
    for (const stored of ["foreign", null]) {
      expect(lastWorkspace(own, stored), String(stored)).toBe(own[0]);
    }
    expect(lastWorkspace([], "a")).toBeUndefined();
  });
});
