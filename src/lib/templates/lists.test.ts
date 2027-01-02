import { describe, expect, it, vi } from "vitest";
import type { ListEntry, ListWithEntries } from "@/lib/catalogs/lists";
import type { StatusCategory } from "@/lib/catalogs/rules";

vi.mock("@/lib/catalogs", () => ({}));
vi.mock("@/lib/catalogs/lists", () => ({}));
vi.mock("@/lib/fields", () => ({}));
const { chooseList, findListed, ownList } = await import("./lists");

/** Its entries have the ids of the list with the number of their place. */
const list = (
  id: string,
  ...entries: [string, StatusCategory?][]
): ListWithEntries => ({
  ...{ id, name: `List ${id}` },
  entries: entries.map(([name, category], i) => ({
    ...{ id: `${id}${i + 1}`, name, category },
  })),
});
const original = { id: "a", name: "Agentur" };
const idea: [string, StatusCategory] = ["Idee", "open"];
const live: [string, StatusCategory] = ["Live", "done"];
const rests: [string, StatusCategory] = ["Ruht", "discarded"];
const agency = [idea, live, rests];
const saved = (entries: ListEntry[], isOld = false) => ({
  original: isOld ? null : original,
  entries,
});
const template = saved(list("a", ...agency).entries);
const standard = list("s", ["Offen", "open"], ["Erledigt", "done"]);
const uses = (...ids: string[]) => new Set(ids);
const idOf = (...args: Parameters<typeof chooseList>) =>
  chooseList(...args)?.id ?? null;

describe("the list for a project of a template", () => {
  it("is the one of the original while it has what the template names", () => {
    const now = list("a", ["Entwurf", "open"], ["Fertig", "done"]);
    const lists = [standard, now];
    expect(idOf(template, lists, uses("a1", "a2"))).toBe("a");
    // The third one is gone.
    expect(idOf(template, lists, uses("a3"))).toBeNull();
    expect(idOf(template, lists, uses())).toBe("a");
    // Of another stage it is another one.
    now.entries.push({ id: "x", name: "Ruht", category: "done" });
    expect(idOf(template, lists, uses("a3"))).toBeNull();
    now.entries.push({ id: "y", name: "ruht ", category: "discarded" });
    expect(idOf(template, lists, uses("a3"))).toBe("a");
  });

  it("is otherwise the oldest with the same entries in the same order", () => {
    const other = [
      list("b", idea, live),
      list("c", live, idea, rests),
      list("d", idea, live, rests, ["Mehr", "open"]),
      list("e", idea, ["Live", "open"], rests),
    ];
    expect(idOf(template, other, uses())).toBeNull();
    const same = list("f", ["IDEE", "open"], live, rests);
    const twin = list("g", ...agency);
    expect(idOf(template, [...other, same, twin], uses("a1"))).toBe("f");
    expect(findListed(template.entries[0]!, same.entries)).toBe("f1");
  });

  it("is of an old template the first that has what it names", () => {
    const old = saved(list("o", ["Live", "done"]).entries, true);
    const lists = [standard, list("b", ...agency), list("c", ...agency)];
    expect(idOf(old, lists, uses("o1"))).toBe("b");
    expect(idOf(old, [standard], uses("o1"))).toBeNull();
    // Nothing that is left in it names one.
    expect(idOf(old, lists, uses())).toBe("s");
    expect(idOf(saved([], true), lists, uses())).toBe("s");
  });

  it("is otherwise its own, with the entries of the template", () => {
    expect(ownList(template, standard, uses())).toEqual({
      ...{ name: "Agentur", entries: template.entries },
    });
    const old = saved(
      list(
        "o",
        ["live", "done"],
        ["erledigt", "done"],
        ["Live", "done"],
        ["Nie", "open"],
      ).entries,
      true,
    );
    const own = ownList(old, standard, uses("o1", "o2", "o3"));
    expect(own.name).toBe("List s");
    expect(own.entries.map(({ name }) => name)).toEqual([
      ...["Offen", "Erledigt", "live"],
    ]);
  });
});

it("tells lists apart whose checkbox sets another status", () => {
  const marked = (at: number) => {
    const made = list("b", idea, live, ["Archiviert", "done"]);
    made.entries[at]!.isDefaultDone = true;
    return made;
  };
  const wanted = saved(marked(2).entries);
  expect(chooseList(wanted, [marked(1)], new Set())).toBeNull();
  expect(chooseList(wanted, [marked(2)], new Set())?.id).toBe("b");
});
