import { describe, expect, it } from "vitest";
import { canonical } from "../format/canonical";
import { createRandom, randomPage } from "../format/random-page";
import type { Page, UnknownNode } from "../format/types";
import { checkPage } from "../format/validate";
import { pageToMarkdown } from "../format/write";
import { closePage } from "./close-page";
import { prepareWrite, type PrepareInput } from "./prepare";
import type { Source } from "./source";
import { listTargets } from "./targets";
import { after, findBlock, pageOf, store } from "./test-page";

const INSTANCE = "https://qatlas-one.example";
const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [SEEN, HIDDEN] = [uuid(1), uuid(2)];
const INSIDE = `${INSTANCE}/workspaces/${uuid(3)}/projekte/${uuid(4)}`;

const id = (n: number) => `block000000${n}`;
const node = (
  type: string,
  attrs?: Record<string, unknown>,
  content?: UnknownNode[],
): UnknownNode => ({
  type,
  ...(attrs && { attrs }),
  ...(content && { content }),
});
const text = (value: string, href?: string): UnknownNode => ({
  type: "text",
  text: value,
  ...(href && { marks: [{ type: "link", attrs: { href } }] }),
});
const p = (n: number, ...content: UnknownNode[]) =>
  node("paragraph", { id: id(n) }, content);

const CONTENT = [
  p(1, text("Offen.")),
  p(2, text("Siehe "), text("Geheimer Ort", INSIDE), text(" und mehr.")),
  p(3, text("Mit "), node("mention", { account: HIDDEN })),
  node("bookmark", { id: id(4), href: INSIDE, title: "Geheimer Ort" }),
  node("image", { id: id(5), file: SEEN, alt: "Plan" }),
  node("file", { id: id(6), file: HIDDEN }),
  node("table", { id: id(7) }, [
    node("tableRow", { id: "row000000001" }, [
      node("tableHeader", {}, [text("Kopf")]),
    ]),
    node("tableRow", { id: "row000000002" }, [
      node("tableCell", {}, [text("Geheim", INSIDE)]),
    ]),
  ]),
  node("callout", { id: id(8), kind: "note" }, [
    p(9, text("Innen ")),
    node("base", { id: "block0000010", base: HIDDEN }),
  ]),
];
const base = store(CONTENT);
const closed: NonNullable<PrepareInput["closed"]> = {
  visible: [{ kind: "file", id: SEEN }],
  instance: INSTANCE,
};
/** What whoever has the share reads. */
const given = (source: Source, { visible, instance } = closed) =>
  pageToMarkdown(
    closePage(pageOf(source), visible, instance),
    () => "Keine Berechtigung",
  );
const prepare = (
  markdown: string,
  allowLoss?: PrepareInput["allowLoss"],
  of = base,
) => prepareWrite({ base: of, markdown, allowLoss, closed });
function written(result: ReturnType<typeof prepare>): Page {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return pageOf(after(base, ...(result.change ? [result.change.update] : [])));
}
function changed(from: string, to: string) {
  const markdown = given(base);
  expect(markdown).toContain(from);
  return markdown.replace(from, to);
}

describe("a page that comes back from whoever has a share", () => {
  it("shows its author nothing hidden, and stays the same when nothing was changed", () => {
    expect(given(base)).not.toMatch(new RegExp(`${HIDDEN}|Geheim|projekte`));
    const result = prepare(given(base));
    expect(result).toMatchObject({ ok: true, change: null, newTargets: [] });

    const random = createRandom(199);
    for (let n = 0; n < 100; n++) {
      const page = canonical(randomPage(random));
      if (!checkPage(page).ok) continue;
      const source = store(page.content);
      const all = listTargets(page.content ?? []);
      const nothing = { visible: all.slice(n % 3), instance: INSTANCE };
      const same = prepareWrite({
        base: source,
        markdown: given(source, nothing),
        closed: nothing,
      });
      expect(same).toMatchObject({ ok: true, change: null });
    }
  });

  it("keeps what it hides beside a block that was changed, moved or added", () => {
    const page = written(prepare(changed("Offen.", "Offen!\n\nNeu.")));
    const [first, second, ...rest] = page.content as unknown as UnknownNode[];
    expect(first).toEqual(p(1, text("Offen!")));
    expect(second!.content).toEqual([text("Neu.")]);
    expect(rest).toEqual(pageOf(base).content!.slice(1));

    // Also inside of the block around it.
    const inner = written(prepare(changed("Innen", "Drinnen")));
    expect(findBlock(inner, "block0000010")!.attrs!.base).toBe(HIDDEN);

    const markdown = given(base);
    const moved = written(
      prepare(`${markdown.replace("Offen.\n\n", "")}\n\nOffen.`),
    );
    expect(findBlock(moved, id(4))!.attrs!.href).toBe(INSIDE);
  });

  it.each([
    ["changes no block that hides a link", " und mehr", " und weniger", 2],
    ["changes no block that hides a mention", "Mit ", "Ohne ", 3],
    ["removes no link", "Siehe Keine Berechtigung und mehr.\n\n", "", 2],
  ])("%s without a word", (_, from, to, block) => {
    const losses = [{ id: id(block), kind: "hidden" }];
    expect(prepare(changed(from, to))).toEqual({
      ok: false,
      error: { code: "content_would_be_lost", losses, unusedAllowances: [] },
    });
  });

  it("changes a row beside one that hides something", () => {
    const page = JSON.stringify(written(prepare(changed("Kopf", "Spalte"))));
    expect(page).toContain("Spalte");
    expect(page.split(INSIDE)).toHaveLength(4);
  });

  it("names a block that is taken out with what it shows once", () => {
    const markdown = given(base).replace(/::file\[.*\n\n/, "");
    const loss = { id: id(6), kind: "file" as const };
    expect(prepare(markdown)).toMatchObject({ error: { losses: [loss] } });
    expect(findBlock(written(prepare(markdown, [loss])), id(6))).toBe(
      undefined,
    );
  });

  it("loses it only when its author says so", () => {
    const markdown = changed(" und mehr", " und weniger");
    const loss = { id: id(2), kind: "hidden" as const };
    const page = written(prepare(markdown, [loss]));
    expect(findBlock(page, id(2))).toEqual(
      p(2, text("Siehe Keine Berechtigung und weniger.")),
    );
    expect(findBlock(page, id(4))!.attrs!.href).toBe(INSIDE);
    expect(written(prepare(markdown, "all"))).toEqual(page);
  });

  it("points to something new when a hidden object is named once more", () => {
    const result = prepare(
      `${given(base)}\n\n:mention[x]{account="hidden"}\n\n::file[x]{file="${HIDDEN}"}`,
    );
    // The page has the file already, and naming it again opens nothing.
    expect(result).toMatchObject({
      ok: true,
      newTargets: [{ kind: "account", id: "hidden" }],
    });
  });
});
