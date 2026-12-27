// @vitest-environment happy-dom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  areaOf,
  shownArea,
  storedPage,
  useLastPages,
  useRememberPage,
  type Area,
} from "./app-return";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe("shownArea", () => {
  const shown = (
    pathname: string,
    account: { admin: boolean; hasWorkspace: boolean },
    cameFrom: Area = "work",
  ) => shownArea(pathname, account, cameFrom);

  it("follows the address for an instance admin with a workspace", () => {
    const account = { admin: true, hasWorkspace: true };
    expect(shown("/admin", account)).toBe("instance");
    expect(shown("/admin/konten", account)).toBe("instance");
    expect(shown("/administration", account, "instance")).toBe("work");
    expect(shown("/workspaces/w/mitglieder", account, "instance")).toBe("work");
    expect(shown("/konto/tokens", account)).toBe("work");
    expect(shown("/konto/tokens", account, "instance")).toBe("instance");
  });

  it("is always the instance for an instance admin without one", () => {
    const account = { admin: true, hasWorkspace: false };
    for (const path of ["/admin/konten", "/konto", "/hinweise", "/suche"]) {
      expect(shown(path, account), path).toBe("instance");
    }
  });

  it("is never the instance for anybody else", () => {
    for (const hasWorkspace of [true, false]) {
      for (const path of ["/admin", "/konto", "/hinweise"]) {
        expect(
          shown(path, { admin: false, hasWorkspace }, "instance"),
          path,
        ).toBe("work");
      }
    }
  });
});

describe("storedPage", () => {
  it("keeps a page of its area with its query", () => {
    const accounts = "/admin/konten?suche=mira";
    expect(storedPage("instance", accounts)).toBe(accounts);
    const settings = "/workspaces/w/mitglieder";
    expect(storedPage("work", settings)).toBe(settings);
  });

  it("refuses a page of the other area and of the own account", () => {
    for (const path of [
      "/workspaces/w/projekte",
      "/admin/../hinweise",
      "/konto",
    ]) {
      expect(storedPage("instance", path), path).toBeNull();
    }
    for (const path of ["/admin", "/hinweise/../admin/konten", "/konto?a"]) {
      expect(storedPage("work", path), path).toBeNull();
    }
    expect(areaOf("/konto/zwei-faktor")).toBeNull();
  });

  it("refuses what leads elsewhere or would be noted", () => {
    for (const value of [
      null,
      "",
      "https://evil.test/admin",
      "//evil.test/admin",
      "/\\evil.test/admin",
      "/api/v1/instance/overview",
      "/workspaces/w/einsicht/i",
      "/workspaces/w/x/../einsicht/i/seiten/s",
    ]) {
      for (const area of ["work", "instance"] as const) {
        expect(storedPage(area, value), String(value)).toBeNull();
      }
    }
  });
});

describe("the last pages", () => {
  const visit = (
    accountId: string,
    address: string,
    area: Area | null = areaOf(address.split("?")[0]!),
    isSettings = false,
  ) =>
    renderHook(() =>
      useRememberPage({ accountId, address, area, isSettings }),
    ).unmount();
  const last = (accountId: string) =>
    renderHook(() => useLastPages(accountId)).result.current;

  it("are kept per area and account", () => {
    visit("a", "/workspaces/w/projekte/p?darstellung=kanban");
    visit("a", "/workspaces/w/mitglieder", "work", true);
    visit("a", "/admin/konten");
    visit("a", "/konto");
    expect(last("a")).toEqual({
      area: "instance",
      app: "/workspaces/w/projekte/p?darstellung=kanban",
      work: "/workspaces/w/mitglieder",
      instance: "/admin/konten",
    });
    expect(last("b")).toEqual({
      area: "work",
      app: null,
      work: null,
      instance: null,
    });
  });

  it("leave out an inspected object, but not that somebody works", () => {
    visit("a", "/workspaces/w/projekte");
    visit("a", "/admin");
    visit("a", "/workspaces/w/einsicht/i/seiten/s");
    expect(last("a")).toMatchObject({
      area: "work",
      work: "/workspaces/w/projekte",
    });
  });

  it("leave out what is not to be remembered", () => {
    visit("a", "/admin", null);
    expect(last("a")).toMatchObject({ area: "work", instance: null });
  });
});
