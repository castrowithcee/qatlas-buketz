import { describe, expect, it } from "vitest";
import { ignoredNotes, moveTarget, savedViewHref } from "./saved-view";
import {
  DEFAULT_VIEW,
  defaultView,
  readView,
  viewQuery,
  type ViewSource,
} from "./view-options";

const source: ViewSource = {
  me: "me",
  statuses: [],
  types: [],
  labels: [],
  sections: [],
  people: [],
  fields: [],
};
const id = "0b9f2a52-7c1e-4a3b-9d3e-1f2a3b4c5d6e";

describe("the open view in the address", () => {
  it("is read and written with the display options", () => {
    const options = readView(
      new URLSearchParams(`ansicht=${id.toUpperCase()}&richtung=ab`),
      source,
    );
    expect(options.view).toBe(id);
    expect(viewQuery(options)).toBe(`?richtung=ab&ansicht=${id}`);
    expect(savedViewHref("/workspaces/w/projekte/p", options)).toBe(
      `/workspaces/w/projekte/p?richtung=ab&ansicht=${id}`,
    );
  });

  it("is dropped when it is no id", () => {
    const options = readView(new URLSearchParams("ansicht=x"), source);
    expect(options).toEqual(DEFAULT_VIEW);
    expect(viewQuery(options)).toBe("");
  });
});

describe("the presentation in the address", () => {
  const read = (query: string) => readView(new URLSearchParams(query), source);

  it("is left out for the plain list and written otherwise", () => {
    expect(viewQuery(read("darstellung=liste"))).toBe("");
    expect(viewQuery(read("darstellung=kanban"))).toBe("?darstellung=kanban");
    expect(viewQuery(read("darstellung=tabelle"))).toBe("?darstellung=tabelle");
  });

  it("names the list beside a saved view, which may be stored otherwise", () => {
    expect(viewQuery(read(`darstellung=liste&ansicht=${id}`))).toBe(
      `?darstellung=liste&ansicht=${id}`,
    );
    // Nothing said: the view decides.
    expect(read(`ansicht=${id}`).presentation).toBeUndefined();
    expect(viewQuery(read(`ansicht=${id}`))).toBe(`?ansicht=${id}`);
  });

  it("is passed over when it is none", () => {
    expect(read("darstellung=board")).toEqual(DEFAULT_VIEW);
  });
});

describe("over several projects", () => {
  const across = { ...source, acrossProjects: true };

  it("knows no sections and no order by hand", () => {
    const options = readView(
      new URLSearchParams(
        "gruppe=abschnitt&sortierung=reihenfolge&spalten=abschnitt",
      ),
      across,
    );
    expect(options).toEqual(defaultView(across));
    expect(options).toMatchObject({ group: "keine", sort: "deadline" });
  });
});

describe("ignoredNotes", () => {
  it("names the parts once and shows no id", () => {
    const notes = ignoredNotes(
      [
        { key: "gruppe", value: `feld.${id}` },
        { key: "status", value: id },
        { key: "status", value: "x" },
        { key: `feld.${id}`, value: id },
        { key: "felder", value: `feld.${id}` },
      ],
      source,
    );
    expect(notes).toEqual([
      "die Gruppierung",
      "ein Wert im Filter „Status“",
      "ein Filter nach einem Feld, das es hier nicht mehr gibt",
      "Spalten der Tabelle",
    ]);
    expect(notes.join()).not.toContain(id);
  });
});

describe("moveTarget", () => {
  const ids = ["a", "b", "c"];
  it("names the view to stand behind", () => {
    expect(moveTarget(ids, "c", -1)).toBe("a");
    expect(moveTarget(ids, "b", -1)).toBeNull();
    expect(moveTarget(ids, "a", 1)).toBe("b");
  });
  it("does not move past the ends", () => {
    expect(moveTarget(ids, "a", -1)).toBeUndefined();
    expect(moveTarget(ids, "c", 1)).toBeUndefined();
  });
});
