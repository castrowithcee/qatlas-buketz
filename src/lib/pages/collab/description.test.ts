import { describe, expect, it } from "vitest";
import type { UnknownNode } from "../format/types";
import {
  compactDescription,
  descriptionState,
  findDescriptionBase,
  mergeDescription,
  prepareDescription,
} from "./description";
import {
  blocksFrom,
  blocksOf,
  edit,
  retype,
  send,
  sendBoth,
  stored,
  textOf,
  type Stored,
} from "./test-description";
import { trimEnds } from "../format/trim-ends";
import { nodesIn } from "./test-page";
import { isTextOf } from "./text-output";

/** Everything canonical Markdown spells in another way or does not know. `EINS` and `ZWEI` are the places to change. */
const UNUSUAL: Record<string, string> = {
  "lists with stars": "* a\n* EINS\n    * tief\n    * tiefer\n* ZWEI\n\nEnde\n",
  "wide list marks": "-   a\n-   EINS\n\n    noch ein Absatz\n-   ZWEI",
  "numbers with brackets": "1) a\n1) EINS\n1) ZWEI\n",
  "headings with underlines":
    "Titel EINS\n==========\n\nText\nmit Umbruch\n\nUnter ZWEI\n---\nText",
  "carriage returns": "Absatz EINS\r\n\r\n* a\r\n* ZWEI\r\n",
  "mixed line endings": "Absatz EINS\r\n\r\n* a\n* ZWEI\r\nmehr\n",
  "no line feed at the end": "a\n\nEINS\n\nZWEI",
  "many line feeds": "\n\na\n\n\n\nEINS\n\n\nZWEI\n\n\n",
  "link definitions":
    "Siehe [EINS][a] und [b].\n\n[a]: https://example.org/a 'Titel'\n[b]: <https://example.org/b>\n\nZWEI mit [Link][a]\n",
  "raw HTML":
    '<div class="x">\n  <b>EINS</b>\n</div>\n\n<!-- Kommentar -->\nText ZWEI<br>mit `<i>`\n',
  table:
    "Name|Wert\n-|:-:\nEINS|1\n a  |  **b**\nZWEI |3|\n\nText __fett__ und _kursiv_\n",
  footnotes: "Text[^1] EINS\n\n[^1]: Die Fußnote ZWEI\n    geht weiter.\n",
  directives:
    ':::warnung{x="1"}\nEINS\n:::\n\n::karte[Titel]{#id}\n\nText :smile: um 10:30 ZWEI\n',
  "indented code":
    "Text\n\n    code EINS\n      mehr\n\n\tZWEI\n\n```js  meta\nx\n```\n",
  "text broken by hand":
    "Ein langer Absatz, der\nvon Hand umbrochen EINS\n  ist und weiter  \ngeht.\n\n> Zitat\nohne Zeichen ZWEI\n> weiter\n",
  "tasks and escapes":
    "+ [ ] EINS \\* 2*3 & 4 < 5\n+ [X] ZWEI &copy; _\n+ [x]\n",
  "other rules": "***\nEINS\n* * *\nZWEI\n\n___\n",
  mark: "\uFEFFText EINS\n\n* ZWEI\n",
};

const both = (text: string) =>
  text.replace("EINS", "1111").replace("ZWEI", "2222");

describe.each(Object.entries(UNUSUAL))("%s", (_, text) => {
  const start = stored(text);

  it("stays as it is", () => {
    expect(textOf(start)).toBe(text);
    expect(descriptionState({ taskId: "task", text })).toEqual(
      start.updates[0],
    );
  });

  it.each([
    ["EINS", "geändert"],
    ["ZWEI", "ZWEI und mehr"],
  ])("keeps the rest when an editor changes %s", (from, to) => {
    const next = retype(start, from, to);
    expect(textOf(next)).toBe(text.replace(from, to));
    // Back again as well.
    expect(textOf(retype(next, to, from))).toBe(text);
  });

  it("keeps the rest when a text is sent", () => {
    const next = send(start, text.replace("EINS", "1111"));
    expect(textOf(next.source)).toBe(text.replace("EINS", "1111"));
    expect(isTextOf(textOf(next.source), blocksOf(next.source).page)).toBe(
      true,
    );
    expect(textOf(retype(next.source, "ZWEI", "2222"))).toBe(both(text));
  });

  it("takes changes of two authors", () => {
    const result = sendBoth(
      text,
      text.replace("EINS", "1111"),
      text.replace("ZWEI", "2222"),
    );
    if (!("stored" in result)) throw new Error(result.error.code);
    expect(result.text).toBe(both(text));
    expect(textOf(result.stored)).toBe(both(text));
  });
});

describe("an editor adds and removes blocks", () => {
  const contentOf = (node: UnknownNode) => node.content as UnknownNode[];
  /** `change` gets the blocks at the top level. */
  const after = (text: string, change: (blocks: UnknownNode[]) => void) => {
    const { source } = edit(stored(text), (page) =>
      change(page.content as UnknownNode[]),
    );
    const result = textOf(source);
    expect(isTextOf(result, blocksOf(source).page)).toBe(true);
    return result;
  };
  const item = (text: string) => contentOf(blocksFrom(`- ${text}`)[0]!)[0]!;

  it("writes a new item like its neighbours", () => {
    expect(
      after("*   a\n*   b\n\nx\n", ([list]) =>
        contentOf(list!).splice(1, 0, item("neu")),
      ),
    ).toBe("*   a\n*   neu\n*   b\n\nx\n");
    expect(
      after("1) a\n2) b\n3) c\n", ([list]) =>
        contentOf(list!).push(item("neu")),
      ),
    ).toBe("1) a\n2) b\n3) c\n4) neu\n");
  });

  it("writes a new nested item like its neighbours", () => {
    const nested = "+   a\n    * tief\n    * mehr\n+   b\n";
    expect(
      after(nested, ([list]) =>
        contentOf(contentOf(contentOf(list!)[0]!)[1]!).push(item("neu")),
      ),
    ).toBe("+   a\n    * tief\n    * mehr\n    * neu\n+   b\n");
  });

  it("leaves the numbers of other items alone", () => {
    expect(
      after("1. a\n2. b\n3. c", ([list]) => contentOf(list!).splice(1, 1)),
    ).toBe("1. a\n3. c");
  });

  it("writes only the changed row of a table", () => {
    const table = "A|B\n-|-\n 1 |2\n3|  4\n";
    expect(after(table, ([it]) => contentOf(it!).splice(1, 1))).toBe(
      "A|B\n-|-\n3|  4\n",
    );
    expect(
      after(table, ([it]) =>
        contentOf(it!).push(
          contentOf(blocksFrom("|x|y|\n|-|-|\n|5|6|")[0]!)[1]!,
        ),
      ),
    ).toBe("A|B\n-|-\n 1 |2\n3|  4\n| 5 | 6 |\n");
  });

  it("puts a paragraph where it belongs", () => {
    const text = "# A\n__b__\n\n\n* c\n";
    const [added] = blocksFrom("neu");
    const insert = (at: number) =>
      after(text, (blocks) => blocks.splice(at, 0, added!));
    expect(insert(0)).toBe("neu\n\n# A\n__b__\n\n\n* c\n");
    expect(insert(1)).toBe("# A\n\nneu\n\n__b__\n\n\n* c\n");
    expect(insert(2)).toBe("# A\n__b__\n\n\nneu\n\n* c\n");
    expect(insert(3)).toBe("# A\n__b__\n\n\n* c\n\nneu\n");
  });

  it("takes out a paragraph and keeps what stands around", () => {
    const text =
      "__a__\r\n\r\nb\r\n\r\n[x]: https://example.org\r\n\r\n_c_ [x]";
    expect(after(text, (blocks) => blocks.splice(1, 1))).toBe(
      "__a__\r\n\r\n[x]: https://example.org\r\n\r\n_c_ [x]",
    );
    expect(after(text, (blocks) => blocks.splice(2, 1))).toBe(
      "__a__\r\n\r\nb\r\n\r\n[x]: https://example.org",
    );
    expect(after("a\n\nb", (blocks) => blocks.splice(0, 2))).toBe("");
  });

  it("keeps two lists apart whose paragraph between is gone", () => {
    const text = "__x__\n\n* a\n* b\n\nweg\n\n* c\n\n_y_\n";
    expect(after(text, (blocks) => blocks.splice(2, 1))).toBe(
      "__x__\n\n* a\n* b\n\n- c\n\n_y_\n",
    );
  });

  it("changes type and attributes of one block", () => {
    const text = "Titel\n===\n\n+ [ ] __a__\n+ [ ] b\n\n_x_";
    expect(after(text, ([heading]) => (heading!.attrs!.level = 3))).toBe(
      "### Titel\n\n+ [ ] __a__\n+ [ ] b\n\n_x_",
    );
    expect(
      after(text, ([, list]) => {
        contentOf(list!)[1]!.attrs!.checked = true;
      }),
    ).toBe("Titel\n===\n\n+ [ ] __a__\n+ [x] b\n\n_x_");
  });

  it("writes into an empty description", () => {
    expect(
      textOf(
        edit(stored(""), (page) => {
          page.content = blocksFrom("Hallo\n\n- a");
        }).source,
      ),
    ).toBe("Hallo\n\n- a");
  });
});

describe("prepareDescription", () => {
  it("keeps every character of what was sent", () => {
    const start = stored("- a\n- b\n");
    const next = send(start, "* a\n* b");
    expect(textOf(next.source)).toBe("* a\n* b");
    expect(next.blocks).toEqual([]);
    expect(send(next.source, "* a\n* b").plan).toBeNull();
    expect(textOf(send(next.source, "").source)).toBe("");
  });

  it("gives the state of a text without a log", () => {
    const result = prepareDescription({
      base: { format: 0, taskId: "task", text: "a" },
      text: "b",
    });
    if (!result.ok) throw new Error(result.error.code);
    expect(result.converted).toEqual(
      descriptionState({ taskId: "task", text: "a" }),
    );
    const updates = [result.converted!, result.change!.update];
    expect(textOf({ format: 1, updates })).toBe("b");
    expect(textOf({ format: 1, updates: [result.change!.state] })).toBe("b");
  });

  it("keeps the blocks that did not change", () => {
    const start = stored("a\n\nb\n\nc");
    const ids = (source: Stored) =>
      blocksOf(source).page.content!.map(({ attrs }) => attrs!.id);
    const next = send(start, "__a__\n\nneu\n\nb\n\nc").source;
    expect(ids(next).filter((id) => ids(start).includes(id))).toHaveLength(3);
  });

  it("writes a mention without telling who it is", () => {
    const { source } = edit(stored("Hallo"), (page) => {
      const account = "k-1";
      nodesIn(page)[0]!.content!.push({ type: "mention", attrs: { account } });
    });
    expect(textOf(source)).toBe('Hallo:mention[Person]{account="k-1"}');
  });

  it("takes away directives without asking", () => {
    const start = stored(":mention[A]{account=x} und :u[mehr]");
    expect(textOf(send(start, "nichts").source)).toBe("nichts");
  });

  it.each([
    ["too deep", "> ".repeat(20) + "EINS\n\n* ZWEI\u0007\r\n"],
    ["too complex", "*a* ".repeat(2_000) + "\n\nEINS\n* ZWEI"],
    ["too many blocks", "EINS\n\nZWEI\n" + "a\n\n".repeat(5_001)],
  ])("takes a text that is %s", (_, text) => {
    const start = send(stored("vorher"), text).source;
    expect(textOf(start)).toBe(text);
    expect(textOf(stored(text))).toBe(text);
    expect(textOf(retype(start, "EINS", "1111"))).toBe(
      text.replace("EINS", "1111"),
    );
    const result = sendBoth(
      text,
      text.replace("EINS", "1111"),
      text.replace("ZWEI", "2222"),
    );
    expect(result).toMatchObject({ ok: true, text: both(text) });
  });
});

describe("mergeDescription", () => {
  const merge = (base: string, first: string, second: string) => {
    const result = sendBoth(base, first, second);
    if ("stored" in result) {
      expect(textOf(result.stored)).toBe(result.text);
      const { page } = blocksOf(result.stored);
      expect(isTextOf(result.text, page)).toBe(true);
    }
    return result;
  };
  const conflict = { ok: false, error: { code: "block_conflict" } };

  it("joins items of one list and rows of one table", () => {
    expect(
      merge("* a\n* b\n* c", "* a1\n* b\n* c\n* d", "* a\n* b\n* c2"),
    ).toMatchObject({ text: "* a1\n* b\n* c2\n* d" });
    expect(
      merge(
        "A|B\n-|-\n1|2\n3|4",
        "A|B\n-|-\n1|zwei\n3|4",
        "A|B\n-|-\n1|2\n3|vier\n5|6",
      ),
    ).toMatchObject({ text: "A|B\n-|-\n1|zwei\n3|vier\n5|6" });
  });

  it("joins changes in one paragraph", () => {
    const result = merge("eins zwei drei", "EINS zwei drei", "eins zwei DREI");
    expect(result).toMatchObject({ ok: true, text: "EINS zwei DREI" });
    if (result.ok) expect(result.merged).toHaveLength(1);
  });

  it("keeps both texts that were added at one place", () => {
    const { text } = merge("a", "a\n\nfremd", "a\n\neigen") as { text: string };
    expect(text.split("\n\n").toSorted()).toEqual(["a", "eigen", "fremd"]);
  });

  it("does not repeat what both have changed", () => {
    expect(merge("a b", "a c", "a c")).toMatchObject({
      change: null,
      text: "a c",
    });
    expect(
      merge("a\n\nb\n\nc", "A\n\nb\n\nneu\n\nc", "A\n\nneu\n\nb\n\nneu\n\nd"),
    ).toMatchObject({ ok: true });
    expect(
      merge("a\n\nweg\n\nc", "neu\n\na\n\nc", "neu\n\na\n\nd"),
    ).toMatchObject({ text: "neu\n\na\n\nd" });
    expect(merge("eins zwei drei", "1 zwei 3", "1 2 drei")).toMatchObject({
      text: "1 2 3",
    });
  });

  it("joins a new spelling with a change of the content", () => {
    expect(merge("- a\n\nb", "- a\n\nB", "* a\n\nb")).toMatchObject({
      text: "* a\n\nB",
    });
    expect(merge("- a\n\nb", "* a\n\nb", "- a\n\nB")).toMatchObject({
      text: "* a\n\nB",
    });
  });

  it("refuses to remove or convert what someone else has changed", () => {
    expect(merge("a\n\nb\n\nc", "a\n\nb 2\n\nc", "a\n\nc")).toMatchObject(
      conflict,
    );
    expect(merge("a\n\nb", "a\n\nb 2", "a\n\n# b")).toMatchObject(conflict);
    // Not what is still as it was.
    expect(merge("a\n\nb\n\nc", "a 2\n\nb\n\nc", "a\n\nc")).toMatchObject({
      text: "a 2\n\nc",
    });
  });

  it("joins with what an editor has changed", () => {
    const start = stored("__a__\n\n* b\n* c\n");
    const { plan } = send(start, "__a__\n\n* b\n* C\n");
    const theirs = edit(start, (page) => {
      const [first] = page.content as UnknownNode[];
      (first!.content as UnknownNode[])[0]!.text = "A";
    });
    const result = mergeDescription({
      current: theirs.source,
      plan: plan!,
      changedBlocks: theirs.blocks,
    });
    expect(result).toMatchObject({ text: "__A__\n\n* b\n* C\n" });
  });

  it("takes both changes when only together they are too much", () => {
    const base = "*a* ".repeat(200) + "x";
    const result = merge(
      base,
      `${"*b* ".repeat(200)}${base}`,
      `${base} ${"*c* ".repeat(200)}`,
    );
    expect(result).toMatchObject({
      ok: true,
      text: `${"*b* ".repeat(200)}${base} ${"*c* ".repeat(200)}`,
    });
  });
});

describe("compactDescription", () => {
  const compact = (source: Stored): Stored => {
    const result = compactDescription(source.updates);
    if (!result.ok) throw new Error(result.error.code);
    return { ...source, updates: [result.state] };
  };
  const holds = ({ updates }: Stored, text: string) =>
    updates.some((update) => Buffer.from(update).includes(text));

  it("keeps the text and the blocks, but not what was removed", () => {
    const start = stored("* eins\n* Geheimnis\n\nzwei\n");
    const removed = send(start, "* eins\n\nzwei\n").source;
    const last = retype(removed, "zwei", "drei");
    expect(holds(last, "Geheimnis")).toBe(true);
    const short = compact(last);
    expect(textOf(short)).toBe("* eins\n\ndrei\n");
    expect(blocksOf(short).page).toEqual(blocksOf(last).page);
    expect(holds(short, "Geheimnis")).toBe(false);
  });

  it("takes the place of the changes below later ones", () => {
    const start = send(stored("eins\n\nzwei"), "eins X\n\nzwei").source;
    const later = send(start, "eins X\n\nzwei\n\ndrei").source;
    const rest = later.updates.slice(start.updates.length);
    const joined = {
      ...start,
      updates: [...compact(start).updates, ...rest],
    };
    expect(textOf(joined)).toBe("eins X\n\nzwei\n\ndrei");
    expect(blocksOf(joined).page).toEqual(blocksOf(later).page);
  });

  it("refuses a log with a gap", () => {
    const start = send(stored("eins"), "eins zwei").source;
    const { updates } = send(start, "eins zwei drei").source;
    expect(compactDescription(updates.slice(2))).toEqual({
      ok: false,
      error: { code: "invalid_state" },
    });
  });
});

describe("findDescriptionBase", () => {
  /** The changes between texts that were sent one after the other. */
  const revisions = (texts: string[]) => {
    let source = stored(texts[0]!);
    const changes = texts.slice(1).map((text) => {
      source = send(source, text).source;
      return source.updates.at(-1)!;
    });
    return { oldest: stored(texts[0]!), changes };
  };
  const find = (texts: string[], text: string) =>
    findDescriptionBase({ ...revisions(texts), text });

  it("finds the revision that was read", () => {
    const texts = ["a", "a\n\nb", "a\n\nb\n\nc", "a\n\nb\n\nc\n\nd"];
    expect(find(texts, "a\n\nb\n\nx y")).toEqual({ ok: true, changes: 1 });
    expect(find(texts, "a\r\n\r\nb\r\n\r\nc")).toEqual({
      ok: true,
      changes: 2,
    });
    expect(find(["a"], "x")).toEqual({ ok: true, changes: 0 });
  });

  it("takes the older of two, and the newest with the same text", () => {
    expect(find(["a b", "a X b"], "a Y b")).toEqual({ ok: true, changes: 0 });
    expect(find(["a", "b", "a", "c"], "a")).toEqual({ ok: true, changes: 2 });
  });

  it("finds one of many, or an older one", () => {
    const texts = Array.from({ length: 80 }, (_, n) =>
      Array.from({ length: n + 1 }, (_, line) => `Zeile ${line}`).join("\n\n"),
    );
    const { oldest, changes } = revisions(texts);
    for (const read of [0, 17, 43, 78, 79]) {
      const text = `${texts[read]} mit mehr`;
      const result = findDescriptionBase({ oldest, changes, text });
      expect(result).toEqual({ ok: true, changes: read });
    }
  });
});

describe("a text that was read without the whitespace at its ends", () => {
  const start = retype(stored("Erster EINS\n\nZweiter ZWEI"), "EINS", "EINS ");

  it("changes nothing when it comes back as it was read", () => {
    const text = textOf(start);
    expect(text).toContain("EINS&#x20;");
    const result = prepareDescription({ base: start, text: trimEnds(text) });
    expect(result).toMatchObject({ ok: true, change: null, plan: null });
  });

  it("leaves the block with the whitespace alone when another one changed", () => {
    const text = trimEnds(textOf(start)).replace("ZWEI", "2222");
    const next = send(start, text);
    expect(textOf(next.source)).toContain("2222");
    const [first] = blocksOf(next.source).page.content as UnknownNode[];
    expect(first).toEqual((blocksOf(start).page.content as UnknownNode[])[0]);
  });
});
