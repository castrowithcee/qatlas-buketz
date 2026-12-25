import { describe, expect, it } from "vitest";
import { rewriteTargets } from "@/lib/export/page-format";
import { listTargets } from "@/lib/pages/collab/targets";
import { canonical, sortedJson } from "@/lib/pages/format/canonical";
import { examplePage } from "@/lib/pages/format/example-page";
import { createRandom, randomPage } from "@/lib/pages/format/random-page";
import { FORMAT_VERSION, type Page } from "@/lib/pages/format/types";
import { checkPage } from "@/lib/pages/format/validate";
import { readArchivePages, type ArchiveObject } from "./archive-page";
import { fillTargets } from "./archive-targets";

const UUID = "019a0c1e-7f1b-7c55-9d1e-0242ac120002";
const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const bytes = (value: unknown) =>
  new TextEncoder().encode(
    typeof value === "string" ? value : JSON.stringify(value),
  );
const read = (value: unknown, objects = new Map<string, ArchiveObject>()) =>
  readArchivePages({ documents: [bytes(value)], objects })[0]!;
const textOf = (json: string) => {
  const texts: string[] = [];
  JSON.parse(json, (key, value) => {
    if (key === "text") texts.push(value);
    return value;
  });
  return texts;
};
const doc = (...content: unknown[]) => ({
  formatVersion: FORMAT_VERSION,
  type: "doc",
  content,
});
const paragraph = (...content: unknown[]) => ({
  type: "paragraph",
  attrs: { id: "blocka000001" },
  content,
});

/** The page as an archive holds it, when pages and files are in it. */
function exported(page: Page) {
  const objects = new Map<string, ArchiveObject>();
  const names = new Map<string, string>();
  const { page: content } = rewriteTargets(
    structuredClone(page),
    (kind, id) => {
      const key = `${kind} ${id}`;
      let name = names.get(key);
      if (!name) {
        const isInside = kind === "page" || kind === "file";
        name = `${isInside ? kind : "outside"}-${names.size + 1}`;
        names.set(key, name);
        objects.set(name, {
          kind,
          title: `Titel ${names.size}`,
          origin: isInside ? uuid(names.size) : null,
        });
      }
      return name;
    },
  );
  return { content, objects };
}

describe("a page of an archive", () => {
  it.each([
    ["the example", [examplePage()]],
    [
      "random pages",
      Array.from({ length: 150 }, (_, seed) =>
        randomPage(createRandom(seed + 1), "page"),
      ),
    ],
  ])("arrives with every block as it is: %s", (_, pages) => {
    for (const page of pages) {
      const { content, objects } = exported(page);
      const { json, error, links } = read(content, objects);
      expect(error).toBeNull();
      const ids = new Map(
        links!.targets.map(({ key }, i) => [key, uuid(1_000 + i)]),
      );
      const filled = fillTargets(json!, links!.targets, ids);
      const result = JSON.parse(filled.json) as Page;
      expect(checkPage(result).ok).toBe(true);
      for (const { id } of listTargets(result.content ?? [])) {
        expect([...ids.values()]).toContain(id);
      }

      // Back with the names of the archive, only what pointed outside is different.
      const back = new Map(
        links!.targets.map(({ key }) => [
          ids.get(key)!,
          [...objects].find(([, it]) => `${it.kind}:${it.origin}` === key)![0],
        ]),
      );
      const again = rewriteTargets(result, (_kind, id) => back.get(id)!).page;
      const blocks = (it: Page) => (it.content ?? []) as object[];
      const isOutside = (it: object) =>
        /"outside-|"hidden"/.test(JSON.stringify(it));
      expect(blocks(again)).toHaveLength(blocks(content).length);
      blocks(content).forEach((block, i) => {
        if (isOutside(block)) return;
        expect(sortedJson(blocks(again)[i])).toBe(sortedJson(block));
      });
      if (!isOutside(content)) {
        expect(sortedJson(again)).toBe(sortedJson(canonical(content)));
      }
    }
  });

  it("says in words what is not in the archive, wherever it stands", () => {
    const objects = new Map<string, ArchiveObject>([
      ["outside-1", { kind: "task", title: "Aufgabe A", origin: null }],
      ["outside-2", { kind: "account", title: "Ada", origin: null }],
      ["outside-3", { kind: "base", title: null, origin: null }],
      ["outside-4", { kind: "board", title: "Ablauf", origin: null }],
      ["outside-5", { kind: "app", title: "Lager", origin: null }],
      ["page-1", { kind: "page", title: "Seite A", origin: uuid(1) }],
    ]);
    const { json, error, links } = read(
      doc(
        paragraph(
          {
            type: "reference",
            attrs: { kind: "task", target: "outside-1" },
            marks: [{ type: "bold" }],
          },
          { type: "mention", attrs: { account: "outside-2" } },
          { type: "reference", attrs: { kind: "page", target: "hidden" } },
          // Ids that somebody wrote into it.
          { type: "mention", attrs: { account: UUID } },
          { type: "reference", attrs: { kind: "page", target: UUID } },
          { type: "reference", attrs: { kind: "task", target: "page-1" } },
        ),
        { type: "base", attrs: { id: "blocka000002", base: "outside-3" } },
        {
          type: "image",
          attrs: { id: "blocka000003", file: UUID, caption: "Unterschrift" },
        },
        { type: "file", attrs: { id: "blocka000004", file: "page-1" } },
        {
          type: "bookmark",
          attrs: { id: "blocka000005", kind: "page", target: UUID },
        },
        { type: "board", attrs: { id: "blocka000006", board: "outside-4" } },
        { type: "app", attrs: { id: "blocka000007", app: "outside-5" } },
      ),
      objects,
    );
    expect(error).toBeNull();
    expect(json).not.toContain(UUID);
    expect(json).not.toContain("page-1");
    expect(listTargets(JSON.parse(json!).content)).toEqual([]);
    expect(textOf(json!)).toEqual([
      "Aufgabe A (Aufgabe nicht übernommen)",
      "@Ada (Erwähnung nicht übernommen)(Seite nicht übernommen, beim Export verborgen)(Erwähnung nicht übernommen)(Seite nicht übernommen)(Aufgabe nicht übernommen)",
      "(Base nicht übernommen)",
      "(Datei nicht übernommen) Unterschrift",
      "(Datei nicht übernommen)",
      "(Seite nicht übernommen)",
      "Ablauf (Board nicht übernommen)",
      "Lager (App nicht übernommen)",
    ]);
    expect(links).toMatchObject({ targets: [], openCount: 12, hidden: 1 });
    expect(links!.open).toHaveLength(11);
    expect(links!.open[0]).toEqual({
      line: 1,
      text: "Aufgabe A",
      kind: "task",
      reason: "outside",
    });
    expect(links!.open[2]).toMatchObject({ kind: "account", reason: "dead" });
  });

  it("points to nothing that is not there when it is written", () => {
    const objects = new Map<string, ArchiveObject>([
      ["file-1", { kind: "file", title: "Plan.txt", origin: UUID }],
    ]);
    const { json, links } = read(
      doc({ type: "file", attrs: { id: "blocka000001", file: "file-1" } }),
      objects,
    );
    expect(links!.targets).toEqual([
      { key: `file:${UUID}`, line: 1, text: "Plan.txt", count: 1 },
    ]);
    const filled = fillTargets(json!, links!.targets, new Map());
    expect(filled.newTargets).toEqual([]);
    expect(filled.json).not.toContain(UUID);
    expect(textOf(filled.json)).toEqual(["Plan.txt (Datei nicht übernommen)"]);
  });

  it("keeps an unknown block, but no id that a later version could follow", () => {
    const { json, notes } = read(
      doc(
        {
          type: "poll",
          attrs: { id: "blocka000001", question: "Wann?", page: UUID },
          content: [{ type: "mention", attrs: { account: UUID } }],
        },
        {
          type: "paragraph",
          attrs: { id: "blocka000002" },
          content: [
            {
              type: "text",
              text: `Text ${UUID}`,
              marks: [{ type: "glow", attrs: { target: UUID } }],
            },
          ],
        },
      ),
    );
    const [poll, text] = JSON.parse(json!).content;
    expect(poll).toEqual({
      type: "poll",
      attrs: { id: "blocka000001", question: "Wann?", page: "hidden" },
      content: [{ type: "mention", attrs: { account: "hidden" } }],
    });
    expect(text.content[0].marks[0].attrs.target).toBe("hidden");
    expect(text.content[0].text).toBe(`Text ${UUID}`);
    expect(notes!.items).toEqual([
      { code: "unknown_block", line: 1, value: "poll" },
    ]);
  });

  it.each([
    ["no JSON", "{", "invalid_content"],
    ["no page", { a: 1 }, "invalid_content"],
    [
      "a newer format",
      { formatVersion: FORMAT_VERSION + 1, type: "x" },
      "newer_format",
    ],
    [
      "a block that breaks the rules",
      doc({ type: "image", attrs: { id: "blocka000001" } }),
      "invalid_content",
    ],
    [
      "too many blocks",
      doc(
        ...Array.from({ length: 5_001 }, (_, i) => ({
          type: "horizontalRule",
          attrs: { id: `b${String(i).padStart(11, "0")}` },
        })),
      ),
      "too_many_blocks",
    ],
    ["deep nesting", `${"[".repeat(1e6)}${"]".repeat(1e6)}`, "invalid_content"],
  ])("is refused with %s", (_, value, code) => {
    expect(read(value)).toMatchObject({
      json: null,
      error: { code },
      links: null,
    });
  });
});
