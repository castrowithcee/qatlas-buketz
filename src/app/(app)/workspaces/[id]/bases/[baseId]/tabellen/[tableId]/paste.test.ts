import { expect, it } from "vitest";
import { pastedNames, planCells } from "./paste";
import { entryOf, fieldOf, first } from "./test-table";

const number = fieldOf("number");
const made = fieldOf("created_at", { id: "made", name: "Angelegt" });
const link = fieldOf("link", { id: "link", name: "Winzer" });
const needed = fieldOf("text", { id: "need", name: "Ort", required: true });
const fields = [first, number, made, link, needed];
const plan = (more: Partial<Parameters<typeof planCells>[0]>) =>
  planCells({
    rows: [],
    entries: [],
    cells: fields,
    canAdd: true,
    presets: {},
    fields,
    people: [],
    ...more,
  });

it("tells whose names are pasted into cells for a person, each once", () => {
  const cells = [first, fieldOf("person"), number, fieldOf("person")];
  const rows = [
    ["Kiste", " Anna ", "1", "Bela"],
    ["Fass", "Anna"],
    ["", ""],
  ];
  expect(pastedNames(rows, cells)).toEqual(["Anna", "Bela"]);
  expect(pastedNames([["5"]], [number])).toEqual([]);
});

it("takes every valid value and tells the others with place, text and reason", () => {
  const entries = [
    entryOf("e", { name: "A", number: 1, need: "x" }),
    entryOf("f", { name: "B", need: "x" }),
    undefined,
  ];
  const { jobs, problems, notes } = plan({
    entries,
    rows: [
      ["A", "viel", "gestern", "Hof", "Keller", "zu viel"],
      ["B2", "2,5", "", "", " "],
      ["C", "3"],
      ["Neu", "4", "", "", "Halle"],
      ["", "", "", "", ""],
    ],
  });
  expect(jobs).toEqual([
    {
      label: "Zeile 1 („A“)",
      entry: entries[0],
      // The name stays the same, so it is not written.
      values: { need: ["Keller"] },
      entered: { need: "Keller" },
    },
    {
      label: "Zeile 2 („B“)",
      entry: entries[1],
      values: { name: ["B2"], number: ["2.5"] },
      entered: { name: "B2", number: "2,5" },
    },
    {
      label: "Zeile 4",
      entry: undefined,
      values: { name: ["Neu"], number: ["4"], need: ["Halle"] },
      entered: { name: "Neu", number: "4", need: "Halle" },
    },
  ]);
  expect(problems).toEqual([
    {
      label: "Zeile 1 („A“)",
      field: "F-number",
      text: "viel",
      reason: "Das ist keine Zahl.",
    },
    {
      label: "Zeile 2 („B“)",
      field: "Ort",
      text: " ",
      reason: "Dieses Feld ist Pflicht und darf nicht leer sein.",
    },
    { label: "Zeile 3", reason: "Diesen Eintrag gibt es hier nicht mehr." },
  ]);
  expect(notes).toEqual([
    "Übergangen, weil sich diese Felder hier nicht ändern lassen: Angelegt, Winzer.",
    "1 Spalte hatte keinen Platz.",
  ]);
});

it("adds entries only where they have a place, with what the view demands", () => {
  const rows = [["A"], ["B"], [""]];
  expect(plan({ rows, canAdd: false })).toEqual({
    jobs: [],
    problems: [],
    notes: [
      "2 Zeilen hatten keinen Platz. Neue Einträge entstehen beim Einfügen nur ohne Sortierung und ohne Gruppen.",
    ],
  });
  const { jobs } = plan({ rows, presets: { number: ["5"], name: ["x"] } });
  expect(jobs.map(({ values }) => values)).toEqual([
    { number: ["5"], name: ["A"] },
    { number: ["5"], name: ["B"] },
  ]);
});

it("changes an entry that stands in several groups only once", () => {
  const entry = entryOf("e", { name: "A" });
  const { jobs, problems } = plan({
    entries: [entry, entry],
    rows: [["B"], ["C"]],
  });
  expect(jobs.map(({ values }) => values)).toEqual([{ name: ["B"] }]);
  expect(problems.map(({ label }) => label)).toEqual(["Zeile 2 („A“)"]);
});
