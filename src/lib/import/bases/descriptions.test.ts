import { describe, expect, it } from "vitest";
import { descriptionHere, filesInDescription } from "./descriptions";

const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;
const files = new Map([
  [id(1), { fileId: id(9) }],
  [id(2), { fileId: null }],
]);
const here = (text: string) => descriptionHere(text, files);

describe("a description of the source", () => {
  it.each([
    [`:ref[Prüfen]{task="${id(5)}"} heute`, "Prüfen heute"],
    [`:mention[Max]{account="${id(5)}"}, bitte`, "Max, bitte"],
    [`[Plan](/workspaces/${id(5)}/projekte/${id(6)})`, "Plan"],
    [`:ref[Plan]{file="${id(2)}"}`, "Plan"],
    [`![Bild](/api/v1/files/${id(3)}/content)`, "Bild"],
    [`:ref[a\\]b]{page="${id(5)}"}`, "a\\]b"],
  ])("names no object of this instance: %s", (text, expected) => {
    expect(here(text)).toBe(expected);
  });

  it("names the files that came along", () => {
    const text = `:ref[Plan]{file="${id(1)}"} ![B](/api/v1/files/${id(1)}/content)`;
    expect(here(text)).toBe(text.replaceAll(id(1), id(9)));
    expect(filesInDescription(text)).toEqual([id(1), id(1)]);
  });

  it.each([
    "Nur Text [x] (y) /workspaces/z",
    "https://buketz.test/workspaces/a und [Seite](https://example.test/a)",
    `[Dort](https://buketz.test/workspaces/${id(5)}/projekte/${id(6)})`,
    ':ref[hidden]{task="hidden"}',
    "",
  ])("stays as it is otherwise: %s", (text) => {
    expect(here(text)).toBe(text);
    expect(filesInDescription(text)).toEqual([]);
  });
});
