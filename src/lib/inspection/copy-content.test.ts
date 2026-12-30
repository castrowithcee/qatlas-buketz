import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  projectPath,
  personalPath,
  pagePath,
  taskPath,
} from "@/lib/auth/routes";
import { BoardDocument, fileOf, type BoardElement } from "@/lib/boards/format";
import type { Target } from "@/lib/pages/collab";
import { prepareRestore } from "@/lib/pages/collab/restore";
import { FORMAT_VERSION, type Page } from "@/lib/pages/format/types";
import {
  boardFiles,
  boardForCopy,
  boardTargets,
  descriptionForCopy,
  descriptionTargets,
  pageForCopy,
} from "./copy-content";

const instance = new URL("https://qatlas-one.example");
const [ws, area, hidden, team, file, copy, lost, person] = Array.from(
  { length: 8 },
  () => randomUUID(),
) as [string, string, string, string, string, string, string, string];
const files = new Map([[file, copy]]);
const keeps = ({ id }: Target) => id === team;
const secret = `${instance.origin}${pagePath(ws, { kind: "personal", id: area }, hidden)}`;
const known = `${instance.origin}${taskPath(ws, randomUUID(), team)}`;

describe("a page", () => {
  const block = (id: string, content: unknown[]) => ({
    type: "paragraph",
    attrs: { id },
    content,
  });
  const text = (value: string, href?: string) => ({
    type: "text",
    text: value,
    ...(href && { marks: [{ type: "link", attrs: { href } }] }),
  });
  const reference = (kind: string, target: string) => ({
    type: "reference",
    attrs: { kind, target },
  });
  const page = {
    formatVersion: FORMAT_VERSION,
    type: "doc",
    content: [
      block("block00000ax", [text("Siehe "), reference("page", hidden)]),
      block("block00000bx", [reference("task", team)]),
      block("block00000cx", [
        text("Geheimer Titel", secret),
        text(" und "),
        text("Handbuch", "https://example.org/"),
      ]),
      block("block00000dx", [{ type: "mention", attrs: { account: person } }]),
      { type: "image", attrs: { id: "block00000ex", file, alt: "Plan" } },
      { type: "file", attrs: { id: "block00000fx", file: lost } },
      {
        type: "bookmark",
        attrs: { id: "block00000gx", href: secret, title: "Geheim" },
      },
    ],
  } as unknown as Page;

  it("goes without what the team must not learn of", () => {
    const { json, newTargets, omitted } = pageForCopy(page, {
      instance,
      files,
      keeps,
    });
    for (const id of [hidden, area, lost, person, file, "Geheim"]) {
      expect(json).not.toContain(id);
    }
    expect(json).toContain("https://example.org/");
    expect(newTargets).toEqual([
      { kind: "task", id: team },
      { kind: "file", id: copy },
    ]);
    expect(omitted.toSorted()).toEqual(["files", "links", "mentions"]);
    expect(
      prepareRestore({
        base: { format: FORMAT_VERSION, updates: [Uint8Array.of(0, 0)] },
        version: { json },
      }),
    ).toMatchObject({ ok: true });
  });

  it("says nothing when nothing was left out", () => {
    const plain = {
      ...page,
      content: [block("block00000ax", [text("Keine Berechtigung")])],
    } as unknown as Page;
    expect(pageForCopy(plain, { instance, files, keeps })).toMatchObject({
      newTargets: [],
      omitted: [],
    });
  });
});

describe("a board", () => {
  const element = (id: string, more: object) =>
    ({
      id,
      type: "image",
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      ...more,
    }) as unknown as BoardElement;

  it("shows the copies of its images and no address of an area", () => {
    const board = BoardDocument.create([
      element("a", { customData: { file, other: 1 }, link: known }),
      element("b", { customData: { file: lost }, link: secret }),
      element("c", { link: "https://example.org/" }),
    ]);
    expect(boardFiles(board).toSorted()).toEqual([file, lost].toSorted());
    expect(boardTargets(board, instance)).toEqual([
      { kind: "task", id: team },
      { kind: "page", id: hidden },
    ]);
    const made = boardForCopy(board, { instance, files, keeps });
    expect(made.omitted).toEqual(["files", "links"]);
    const [a, b, c] = ["a", "b", "c"].map((id) => made.board.get(id)!);
    expect(a).toMatchObject({
      customData: { file: copy, other: 1 },
      link: known,
    });
    expect([fileOf(b!), b!.link]).toEqual([undefined, null]);
    expect(c!.link).toBe("https://example.org/");
    // The one of the area stays as it was.
    expect(fileOf(board.get("b")!)).toBe(lost);
  });
});

describe("the description of a task", () => {
  const go = (text: string) => descriptionForCopy(text, { instance, keeps });

  it("loses links and mentions together with their words", () => {
    const gone = "(Link nicht übernommen)";
    for (const [text, expected] of [
      [`Siehe [Geheimer Titel](${secret}).`, `Siehe ${gone}.`],
      [`[Geheim](<${secret}> "Titel") a`, `${gone} a`],
      [`Unter ${secret}.`, `Unter ${gone}`],
      [`![x](/api/v1/files/${hidden}/content)`, gone],
      [`[a](${personalPath(ws, area)})`, gone],
      [`[a](https://woanders.example${projectPath(ws, hidden)})`, gone],
      [`:ref[Geheim]{page="${hidden}"} b`, `${gone} b`],
      [`:web[Geheim]{href="${secret}"}`, gone],
      [`:mention[Mia]{account="${person}"}`, "(Erwähnung nicht übernommen)"],
    ] as const) {
      expect(go(text).description, text).toBe(expected);
      expect(go(text).omitted, text).toHaveLength(1);
    }
  });

  it("keeps everything else as it was written", () => {
    const text = `# Plan\n\n- [ ] und/oder [x](https://example.org/a_(b)) :u[ja]\n- [Aufgabe](${known}) :ref[T]{task="${team}"}\n\n    /workspaces/kein`;
    expect(go(text)).toEqual({ description: text, omitted: [] });
    expect(descriptionTargets(`${text} ${secret}`, instance)).toEqual([
      { kind: "task", id: team },
      { kind: "task", id: team },
      { kind: "page", id: hidden },
    ]);
  });

  it("is done in time for hostile texts", () => {
    const start = performance.now();
    for (const part of [
      "[",
      "[a",
      "[a](/workspaces/",
      "http://",
      ":ref[",
      "\\",
      "[\\]",
    ]) {
      go(part.repeat(Math.floor(100_000 / part.length)));
    }
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
