// @vitest-environment happy-dom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  seekAreaPage,
  storedAreaPage,
  useAreaPages,
  useOverviewInstead,
} from "./area-return";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const workspace = { id: "w", personalPlaces: ["own"] };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  router.replace.mockClear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("storedAreaPage", () => {
  const stored = (area: string, value: unknown) =>
    storedAreaPage(area, workspace, value);

  it("keeps a page of the area with its query", () => {
    for (const [area, page] of [
      ["projects", "/workspaces/w/projekte/p?darstellung=kanban"],
      ["knowledge", "/workspaces/w/geteilt/s"],
      ["files", "/workspaces/w/dateien/ordner/o"],
    ] as const) {
      expect(stored(area, page)).toBe(page);
    }
  });

  it("refuses what is elsewhere, in a personal area or would be noted", () => {
    for (const value of [
      null,
      7,
      "",
      "//evil.test/workspaces/w/projekte",
      "https://evil.test/workspaces/w/projekte",
      "/\\evil.test/workspaces/w/projekte",
      "/api/v1/projects",
      "/",
      "/workspaces/x/projekte/p",
      "/workspaces/w/../x/projekte/p",
      "/workspaces/w/wissen/t",
      "/workspaces/w/projekte/../mitglieder",
      "/workspaces/w/projekte/own",
      "/workspaces/w/einsicht/i",
      "/admin",
    ]) {
      expect(stored("projects", value), String(value)).toBeNull();
    }
  });
});

describe("useAreaPages", () => {
  const visit = (address: string, accountId = "a", id = "w") =>
    renderHook(() =>
      useAreaPages({ accountId, workspace: { ...workspace, id }, address }),
    ).result.current;

  it("keeps the last page per account, workspace and area", () => {
    visit("/workspaces/w/projekte/p");
    visit("/workspaces/w/wissen/t");
    visit("/workspaces/w/projekte/q?suche=a");
    visit("/workspaces/w/projekte/own");
    visit("/workspaces/w/einsicht/i");
    const pageOf = visit("/hinweise");
    expect(pageOf("projects")).toBe("/workspaces/w/projekte/q?suche=a");
    expect(pageOf("knowledge")).toBe("/workspaces/w/wissen/t");
    expect(pageOf("bases")).toBeNull();
    expect(visit("/hinweise", "b")("projects")).toBeNull();
    expect(visit("/hinweise", "a", "x")("projects")).toBeNull();
  });

  it("does without what it cannot read", () => {
    for (const value of ["{", "null", "[1]", '{"projects":{"a":1}}']) {
      sessionStorage.setItem("qatlas-one-last-places:a:w", value);
      expect(visit("/hinweise")("projects"), value).toBeNull();
    }
  });
});

describe("useOverviewInstead", () => {
  const PAGE = "/workspaces/w/projekte/p?a=b";
  const OVERVIEW = "/workspaces/w/projekte";
  const at = (address: string, isNeeded = false) => {
    window.history.replaceState(null, "", address);
    return renderHook(() => useOverviewInstead(isNeeded)).result.current;
  };

  it("leads on from a page that is gone, once", () => {
    seekAreaPage(PAGE, OVERVIEW);
    expect(at(PAGE)).toBe(true);
    expect(router.replace).toHaveBeenCalledWith(OVERVIEW);
    expect(at(PAGE)).toBe(false);
  });

  it("stays for every other way there, for the overview itself and for entered text", () => {
    expect(at(PAGE)).toBe(false);
    seekAreaPage(PAGE, OVERVIEW);
    expect(at("/workspaces/w/projekte/q")).toBe(false);
    seekAreaPage(OVERVIEW, OVERVIEW);
    expect(at(OVERVIEW)).toBe(false);
    seekAreaPage(PAGE, OVERVIEW);
    expect(at(PAGE, true)).toBe(false);
    vi.useFakeTimers();
    seekAreaPage(PAGE, OVERVIEW);
    vi.advanceTimersByTime(60_000);
    expect(at(PAGE)).toBe(false);
    expect(router.replace).not.toHaveBeenCalled();
  });
});
