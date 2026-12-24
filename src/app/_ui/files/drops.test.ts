import { describe, expect, it } from "vitest";
import type { DropZone } from "../drag";
import { describeMove, describeUpload, spotOf } from "./drops";
import type { FilePlace, Listed, Spot, Subject } from "./subject";

const site: FilePlace = { kind: "project", id: "p", name: "Relaunch" };
const team: FilePlace = { kind: "teamspace", id: "t", name: "Handbuch" };
const store: FilePlace = { kind: "base", id: "s", name: "Geräte" };
const listed = (id: string, more: Partial<Listed> = {}): Listed => ({
  kind: "folder",
  id,
  name: `Ordner ${id}`,
  projectId: "p",
  teamspaceId: null,
  personalId: null,
  baseId: null,
  placeName: "Relaunch",
  ...more,
});
const entries = [
  listed("a"),
  listed("f", { kind: "file" }),
  listed("r", { projectId: "nur-lesen" }),
  listed("b", { projectId: null, teamspaceId: "t", placeName: "Handbuch" }),
  listed("g", { projectId: null, baseId: "s", placeName: "Geräte" }),
];
const around = {
  entries,
  home: { place: site, folderId: "a" } as Spot | null,
  places: [site, team, store],
};
const zone = (kind: string, id: string): DropZone => ({ kind, id, name: "X" });
const onto = (one: DropZone, list = one.id) =>
  spotOf({ list, into: true, zone: one }, around);

describe("what takes files", () => {
  it("is a folder of the list in a place that may be changed", () => {
    expect(spotOf({ list: "a" }, around)).toEqual({
      place: site,
      folderId: "a",
      folderName: "Ordner a",
    });
    expect(spotOf({ list: "b" }, around)?.place).toBe(team);
    expect(spotOf({ list: "g" }, around)?.place).toBe(store);
    for (const list of ["f", "r", "weg"]) {
      expect(spotOf({ list }, around), list).toBeNull();
    }
  });

  it("is a step of the path, the first one the top of the place", () => {
    expect(onto(zone("folder", "o"))).toEqual({
      place: site,
      folderId: "o",
      folderName: "X",
    });
    expect(onto(zone("folder", ""))).toEqual({ place: site, folderId: null });
    const target = { list: "", into: true as const, zone: zone("folder", "") };
    expect(spotOf(target, { ...around, home: null })).toBeNull();
    expect(spotOf(target, { ...around, places: [team] })).toBeNull();
  });

  it("is a place of the sidebar that takes files, but no page in it", () => {
    expect(onto(zone("teamspace", "t"))).toEqual({
      place: team,
      folderId: null,
    });
    expect(onto(zone("teamspace", "t"), "eine-seite")).toBeNull();
    // Between the pages of the teamspace.
    expect(
      spotOf({ list: "t", zone: zone("teamspace", "t") }, around),
    ).toBeNull();
    expect(onto(zone("project", "nur-lesen"))).toBeNull();
    expect(onto(zone("base", "b1"))).toBeNull();
  });
});

describe("what a drop says", () => {
  const subject = (more: Partial<Subject> = {}): Subject => ({
    ...listed("f", { kind: "file" }),
    version: 1,
    folderId: "a",
    scanStatus: "clean",
    ...more,
  });
  const folder = (id: string, place = site) => ({
    place,
    folderId: id,
    folderName: `Ordner ${id}`,
  });

  it("names the target, and the place when it is another one", () => {
    expect(describeMove(subject(), folder("c"))).toBe("In „Ordner c“ ablegen");
    expect(describeMove(subject(), folder("b", team))).toBe(
      "In „Ordner b“ in „Handbuch“ ablegen",
    );
    for (const place of [site, team]) {
      expect(describeMove(subject(), { place, folderId: null })).toBe(
        `Nach „${place.name}“ verschieben`,
      );
    }
    expect(describeUpload(folder("c"))).toBe("Hochladen in „Ordner c“");
    expect(describeUpload({ place: team, folderId: null })).toBe(
      "Hochladen in „Handbuch“",
    );
  });

  it("is nothing where it lies already, in itself and without a target", () => {
    expect(describeMove(subject(), folder("a"))).toBeNull();
    expect(
      describeMove(subject({ folderId: null }), {
        place: site,
        folderId: null,
      }),
    ).toBeNull();
    expect(
      describeMove(subject({ kind: "folder", id: "c" }), folder("c")),
    ).toBeNull();
    expect(describeMove(subject(), null)).toBeNull();
  });
});
