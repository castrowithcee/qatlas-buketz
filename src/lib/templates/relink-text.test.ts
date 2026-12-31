import { describe, expect, it } from "vitest";
import type { Target } from "@/lib/pages/collab";
import { relinkPlainText, relinkText, targetsOfText } from "./relink-text";
import { relinkAddress } from "./relink";

const id = (n: number) =>
  `0b0c9a52-6f0e-4f0a-8f5b-${String(n).padStart(12, "0")}`;
const INSTANCE = new URL("https://qatlas-one.test");
const WS = id(1);
const [PROJECT, TASK, OUTER, HIDDEN, PERSON] = [2, 10, 12, 13, 14].map(id) as [
  string,
  string,
  string,
  string,
  string,
];
const [NEW_PROJECT, NEW_TASK] = [3, 20].map(id) as [string, string];
const next = new Map([
  [TASK, NEW_TASK],
  [PROJECT, NEW_PROJECT],
]);
const relinking = {
  target: ({ id: it }: Target) => next.get(it) ?? (it === OUTER ? it : null),
  address: relinkAddress(
    INSTANCE,
    WS,
    { kind: "project", id: NEW_PROJECT },
    ({ id: it }) => next.get(it),
  ),
};
const relinked = (text: string) => relinkText(text, relinking, 1000);

describe("a description", () => {
  it("names the new objects, others by their id alone and hidden ones not at all", () => {
    const text = `Nach :ref[Alter Titel]{task="${TASK}"}, :ref[Geheimer Titel]{page="${OUTER}"} und :ref[Verborgenes]{task="${HIDDEN}"}.`;
    expect(targetsOfText(text).map((it) => it.id)).toEqual([
      TASK,
      OUTER,
      HIDDEN,
    ]);
    expect(relinked(text)).toBe(
      `Nach :ref[Aufgabe]{task="${NEW_TASK}"}, :ref[Seite]{page="${OUTER}"} und (Aufgabe nicht übernommen).`,
    );
  });

  it("loses the people it mentions, with their names", () => {
    const text = `Fragt :mention[Erika Muster]{account="${PERSON}"} oder [@Max \\[M\\]](qatlas-one:account/${PERSON}) dazu.`;
    expect(relinked(text)).toBe("Fragt  oder  dazu.");
  });

  it("leads its addresses to the new objects", () => {
    const task = (project: string, of: string) =>
      `https://qatlas-one.test/workspaces/${WS}/projekte/${project}/aufgaben/${of}`;
    expect(
      relinked(`Siehe [hier](${task(PROJECT, TASK)}?kommentar=${PERSON}).`),
    ).toBe(`Siehe [hier](${task(NEW_PROJECT, NEW_TASK)}).`);
    const outer = `Siehe [hier](${task(OUTER, OUTER)}) und _kursiv_.`;
    expect(relinked(outer)).toBe(outer);
  });

  it("stays as it was written when it names nothing", () => {
    const text = "* Eins\n* Zwei   \n\nZeile mit *Stern*\n";
    expect(relinked(text)).toBe(text);
  });

  it("names nothing any more beyond the limits of the format", () => {
    const text = `:ref[Geheim]{task="${HIDDEN}"} ${"*a* ".repeat(2000)}`;
    const result = relinkText(text, relinking, 100_000);
    expect(result).not.toContain("Geheim");
    expect(result).toContain("*a* *a*");
  });

  it("is never longer than it may be", () => {
    const short = `/workspaces/${WS}/projekte/${PROJECT}/aufgaben/${TASK}`;
    const text = `[hier](${short})`;
    expect(relinkText(text, relinking, text.length)).toHaveLength(text.length);
  });
});

it("instructions keep every character but their addresses", () => {
  const board = (project: string) =>
    `https://qatlas-one.test/workspaces/${WS}/projekte/${project}/board`;
  expect(
    relinkPlainText(
      `Zuerst ${board(PROJECT)}. Dann *_x_* und https://example.org/a_b.`,
      relinking,
      1000,
    ),
  ).toBe(
    `Zuerst ${board(NEW_PROJECT)}. Dann *_x_* und https://example.org/a_b.`,
  );
});
