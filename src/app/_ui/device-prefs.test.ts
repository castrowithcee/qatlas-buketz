import { describe, expect, it } from "vitest";
import {
  devicePrefs,
  lastWorkspace,
  SIDEBAR_CLOSED_COOKIES,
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

  it("folds only the groups that were folded", () => {
    const closed = (name: string) =>
      name === SIDEBAR_CLOSED_COOKIES.teamspaces ? "1" : undefined;
    expect(devicePrefs(closed).closed).toEqual({
      projects: false,
      teamspaces: true,
      bases: false,
    });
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
