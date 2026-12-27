import { describe, expect, it } from "vitest";
import type { AccessPlace } from "@/lib/access";
import { workspaceAccessPath } from "@/lib/auth/routes";
import {
  accessCount,
  changeAccessPath,
  hiddenPlacesText,
  readAccessQuery,
  waysText,
} from "./view";

describe("the address of the access", () => {
  it("carries view, search and person, and leaves out the usual", () => {
    expect(workspaceAccessPath("w")).toBe("/workspaces/w/zugriffe");
    expect(
      workspaceAccessPath("w", { view: "orte", search: "a b", person: "p" }),
    ).toBe("/workspaces/w/zugriffe?sicht=orte&suche=a+b&person=p");
  });

  it("reads anything unknown as the usual view", () => {
    expect(readAccessQuery({ sicht: "x", suche: [" a ", "b"] })).toEqual({
      view: "personen",
      search: "",
      person: "",
    });
    expect(readAccessQuery({ sicht: "links", suche: " a " })).toMatchObject({
      view: "links",
      search: "a",
    });
  });
});

describe("the texts", () => {
  it("counts apps as places", () => {
    expect(accessCount({ placeCount: 0, appCount: 1, pageCount: 0 })).toBe(
      "1 Ort",
    );
    expect(accessCount({ placeCount: 2, appCount: 1, pageCount: 1 })).toBe(
      "3 Orte, 1 Seite",
    );
    expect(hiddenPlacesText(1)).toBe("1 weiterer Ort: Keine Berechtigung");
  });

  it("names through what, with the levels of an app in German", () => {
    const group = { id: "g", name: "Verkauf" };
    expect(
      waysText("app", {
        via: [
          { kind: "direct", group: null, role: "edit" },
          { kind: "owner", group: null, role: "edit" },
        ],
        besides: [
          { kind: "lead", group, role: "view" },
          { kind: "direct", group: null, role: "view" },
        ],
      }),
    ).toEqual({
      via: "Direkt, als Owner",
      besides:
        "außerdem Leitung der Gruppe „Verkauf“: Ansehen, direkt: Ansehen",
    });
  });

  it("changes access only for whoever manages the place", () => {
    const place = {
      kind: "app",
      id: "a",
      base: { id: "b", name: "Base" },
      canManage: false,
    } as AccessPlace;
    expect(changeAccessPath("w", place)).toBeUndefined();
    expect(changeAccessPath("w", { ...place, canManage: true })).toBe(
      "/workspaces/w/bases/b/apps",
    );
  });
});
