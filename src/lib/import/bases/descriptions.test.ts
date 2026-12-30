import { describe, expect, it } from "vitest";
import { findDescriptionLinks } from "@/lib/links/derive";
import { readMarkdownText } from "@/lib/pages/collab/read-text";
import { listTargets } from "@/lib/pages/collab/targets";
import { descriptionHere, filesInDescription } from "./descriptions";

const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;
const instance = new URL("https://qatlas-one.test");
const [F1, HERE, X] = [id(1), id(9), id(7)];
const files = new Map([
  [F1, { fileId: HERE }],
  [id(2), { fileId: null }],
]);
const here = (text: string) => descriptionHere(text, files, instance);
const named = (text: string) => [
  ...findDescriptionLinks(text, instance),
  ...listTargets(readMarkdownText(text, "text").page.content ?? []),
];
const project = `/workspaces/${X}/projekte/${X}`;
const content = (file: string) => `/api/v1/files/${file}/content`;

describe("a description of the source", () => {
  it.each([
    [`:ref[Prüfen]{task="${X}"} heute`, "Prüfen heute"],
    [`:mention[Max]{account="${X}"}, bitte`, "Max, bitte"],
    [`[Plan](${project})`, "Plan"],
    [`:ref[Plan]{file="${id(2)}"}`, "Plan"],
    [`![Bild 1.png](${content(id(3))})`, "Bild 1.png"],
    [`:ref[a\\]b]{page="${X}"}`, "a\\]b"],
    [`:ref[a\nb]{page="${X}"}`, "a\nb"],
    [`:ref[file=${F1}]{page="${X}"}`, `file=${F1}`],
    [`:mention[file=${F1}]{account="${X}"}`, `file=${F1}`],
    [`:ref[a]{file="${F1}" page="${X}"}`, "a"],
    [`:ref[a]{page="${X.replaceAll("-", "")}"}`, "a"],
    [`[a](:ref[${project}]{page="${X}"})`, "a"],
    [`:web[a]{href="${project}"}`, "a"],
    [`[a [b] c](${project})`, "a [b] c"],
    [`[![a](${content(id(3))})](${project})`, "a"],
    [`![a [b] c](${content(id(3))})`, "a \\[b\\] c"],
    [`[a][1] und [1]\n\n[1]: ${project}\n\nEnde`, "a und 1\n\n\n\nEnde"],
    [`[a](${project} "t (x)")`, "a"],
    [`[a](&#47;${project.slice(1)})`, "a"],
    [`[a](\\${project})`, "a"],
    [`[a](${content(X)}?x=(1))`, "a"],
    [`[a](/\\${project.slice(1)})`, "a"],
    [`**[a *b*](${project})** c`, "**a *b*** c"],
  ])("names no object of this instance: %s", (text, expected) => {
    expect(here(text)).toBe(expected);
    expect(named(here(text))).toEqual([]);
  });

  it.each([
    [`[Dort](https://qatlas-one.test${project})`, "Dort"],
    [
      `https://qatlas-one.test${project} ok`,
      `\`https://qatlas-one.test${project}\` ok`,
    ],
    [
      `<https://qatlas-one.test${project}>`,
      `\`https://qatlas-one.test${project}\``,
    ],
    [
      `[https://qatlas-one.test${project}](https://qatlas-one.test${project})`,
      `\`https://qatlas-one.test${project}\``,
    ],
  ])("leads to nothing here by its full address: %s", (text, expected) => {
    expect(named(text)).not.toEqual([]);
    expect(here(text)).toBe(expected);
    expect(named(here(text))).toEqual([]);
  });

  it("names nothing by what is left of a text", () => {
    for (const text of [
      `[:ref[a](${project})]{page="${X}"}`,
      `[[[[[[[a](${project})](${project})](${project})](${project})](${project})](${project})](${project})`,
      `:ref[:ref[a]{page="${X}"}]{page="${X}"}`,
      `[:ref](${project})[a]{page="${X}"}`,
      `:[ref](${project})[a]{page="${X}"}`,
      `:mention[[a]{account="${X}"}](${project})`,
    ]) {
      expect(named(here(text)), text).toEqual([]);
    }
  });

  it("is only code when each round shows the next name", () => {
    const text = (rounds: number) =>
      `:[ref]${"[(]".repeat(rounds)}(${project})${`${project})`.repeat(rounds)}[a]{page="${X}"}`;
    expect(here(text(1))).toBe("a");
    expect(here(text(8))).toMatch(/^```\n[^]*\n```$/);
    expect(named(here(text(8)))).toEqual([]);
  });

  it("names the files that came along", () => {
    const text = `:ref[Plan]{file="${F1}"} ![B](${content(F1)}) [C](${content(F1)} "t")`;
    expect(here(text)).toBe(text.replaceAll(F1, HERE));
    expect(filesInDescription(text)).toEqual([F1, F1, F1]);
  });

  it("changes the address of a file and not its words", () => {
    expect(here(`[${F1}](${content(F1)})`)).toBe(`[${F1}](${content(HERE)})`);
    expect(here(`![${F1}](${content(F1)})`)).toBe(`![${F1}](${content(HERE)})`);
    expect(here(`:ref[file=${F1}]{file="${F1}"}`)).toBe(
      `:ref[file=${F1}]{file="${HERE}"}`,
    );
    expect(here(`[a][${F1}]\n\n[${F1}]: ${content(F1)}`)).toBe(
      `[a][${F1}]\n\n[${F1}]: ${content(HERE)}`,
    );
  });

  it.each([
    "Nur Text [x] (y) /workspaces/z",
    "https://andere.test/workspaces/a und [Seite](https://example.test/a)",
    `[Dort](https://andere.test${project}) https://andere.test${project}`,
    ':ref[hidden]{task="hidden"}',
    `[Hilfe](/hilfe) [b](notizen/${X}.md) &#47;`,
    `\`:ref[a]{page="${X}"}\` und\r\n\r\n    [a](${project})\r\n`,
    "\uFEFF{a}\r\n* b\r\n- [ ] [c](#d) :x[y]{z=1}",
    "| a | b |\n|---|---|\n| 10:30 | [c](tel:110) |",
    "",
  ])("stays as it is otherwise: %s", (text) => {
    expect(here(text)).toBe(text);
    expect(filesInDescription(text)).toEqual([]);
  });

  it("takes time in step with its length", () => {
    for (const part of [
      "[",
      "![[",
      ":ref[",
      "](/workspaces/",
      `[a](${project}) `,
      `:ref[a]{file="${F1}"} `,
      `[a](&#47;api/v1/files/${F1}/content) `,
      `[a]: ${content(F1)}\n`,
      `https://qatlas-one.test${project} `,
    ]) {
      const text = `${X} x](y) ${part.repeat(100_000 / part.length)}`;
      const start = performance.now();
      const closed = here(text);
      expect(performance.now() - start, part).toBeLessThan(10_000);
      expect(named(closed).filter((it) => it.id !== HERE)).toEqual([]);
    }
  });
});
