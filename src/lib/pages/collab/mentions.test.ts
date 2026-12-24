import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { countMentions, type CountMentionsInput } from "./mentions";
import { createTypes, FRAGMENT, loadDoc } from "./state";
import { stored } from "./test-description";

const carl = "0b8f4c1e-6d0a-4a55-9b1c-2f6f3f0f8a01";
const dora = "0b8f4c1e-6d0a-4a55-9b1c-2f6f3f0f8a02";
const id = (name: string) => name.padEnd(12, "0");
const mention = (account: string) => ({ type: "mention", attrs: { account } });
const paragraph = (name: string, ...content: object[]) => ({
  type: "paragraph",
  attrs: { id: id(name) },
  content,
});
const text = (value: string) => ({ type: "text", text: value });

type Edit = (page: Y.XmlFragment, doc: Y.Doc) => void;

/** A page and its changes: who, what, and whether in silence. */
function log(content: object[], ...changes: [string, Edit, "silent"?][]) {
  const doc = new Y.Doc();
  const page = doc.getXmlFragment(FRAGMENT);
  page.insert(0, createTypes(content));
  const state = Y.encodeStateAsUpdate(doc);
  const updates: Uint8Array[] = [];
  doc.on("update", (update: Uint8Array) => updates.push(update));
  for (const [, change] of changes) doc.transact(() => change(page, doc));
  expect(updates).toHaveLength(changes.length);
  return {
    revision: 0,
    counts: null,
    silent: changes.flatMap(([, , silent], n) => (silent ? [n + 1] : [])),
    start: { revision: 0, state },
    updates,
    actors: changes.map(([actor]) => actor),
  } satisfies CountMentionsInput;
}
function count(input: CountMentionsInput) {
  const result = countMentions(input);
  if (!result.ok) throw new Error(result.error.code);
  return result;
}
/** Who is told of whom, as `account<revision`. */
const told = (input: CountMentionsInput) =>
  count(input).mentions.map(
    ({ account, revision }) =>
      `${account === carl ? "carl" : "dora"}<${revision}`,
  );

const add =
  (...content: object[]): Edit =>
  (page) =>
    page.insert(page.length, createTypes(content));
const remove =
  (at: number): Edit =>
  (page) =>
    page.delete(at, 1);
/** Yjs moves a block by making it anew. */
const move =
  (from: number, content: object): Edit =>
  (page) => {
    page.delete(from, 1);
    page.insert(page.length, createTypes([content]));
  };
const write: Edit = (page) =>
  page.insert(0, createTypes([paragraph("text", text("mention"))]));

describe("countMentions", () => {
  it("finds a new mention with its block and the change that added it", () => {
    const page = log(
      [paragraph("a", text("eins"))],
      ["anna", add(paragraph("b", text("für "), mention(carl.toUpperCase())))],
      ["ben", write],
    );
    expect(count(page)).toEqual({
      ok: true,
      counts: { [carl]: 1 },
      mentions: [{ account: carl, block: id("b"), revision: 1 }],
    });
  });

  it("names the row of a mention in a table", () => {
    const table = {
      type: "table",
      attrs: { id: id("t") },
      content: [
        {
          type: "tableRow",
          attrs: { id: id("row") },
          content: [{ type: "tableCell", content: [mention(carl)] }],
        },
      ],
    };
    expect(count(log([], ["anna", add(table)])).mentions[0]!.block).toBe(
      id("row"),
    );
  });

  it("tells nobody whom the text named before", () => {
    const page = [paragraph("a", mention(carl))];
    expect(told(log(page, ["ben", write]))).toEqual([]);
    expect(count(log(page)).counts).toEqual({ [carl]: 1 });
  });

  it("forgets a mention that is gone again", () => {
    const page = log(
      [],
      ["anna", add(paragraph("a", mention(carl)))],
      ["anna", remove(0)],
    );
    expect(count(page)).toMatchObject({ counts: {}, mentions: [] });
  });

  it("does not count what moves, also not with a cut and a later paste", () => {
    const old = paragraph("a", mention(carl));
    const page = [old, paragraph("b", text("x"))];
    expect(told(log(page, ["ben", move(0, old)]))).toEqual([]);
    expect(
      told(
        log(
          page,
          ["ben", remove(0)],
          ["ben", write],
          ["ben", add(paragraph("c", mention(carl)))],
        ),
      ),
    ).toEqual([]);
    // Written anew before the old one goes.
    expect(
      told(
        log(
          page,
          ["ben", add(paragraph("c", mention(carl)))],
          ["ben", remove(0)],
        ),
      ),
    ).toEqual([]);
  });

  it("tells of one more in another place, such as a copy", () => {
    expect(
      count(
        log(
          [paragraph("a", mention(carl))],
          ["ben", add(paragraph("b", mention(carl), mention(dora)))],
        ),
      ).mentions,
    ).toEqual([
      { account: carl, block: id("b"), revision: 1 },
      { account: dora, block: id("b"), revision: 1 },
    ]);
  });

  it("keeps who added it when somebody else moves it", () => {
    const added = paragraph("b", mention(carl));
    expect(
      told(
        log(
          [paragraph("a", text("x"))],
          ["anna", add(added)],
          ["ben", move(1, added)],
        ),
      ),
    ).toEqual(["carl<1"]);
  });

  it("gives each of two who write at once their own", () => {
    const page = log(
      [paragraph("a", mention(carl))],
      ["anna", add(paragraph("b", mention(carl)))],
      ["ben", add(paragraph("c", mention(carl)))],
    );
    expect(told(page)).toEqual(["carl<1", "carl<2"]);
    // Anna takes hers back, or the old one in its place: what is left is of Ben.
    expect(
      told({
        ...log(
          [paragraph("a", mention(carl))],
          ["anna", add(paragraph("b", mention(carl)))],
          ["ben", add(paragraph("c", mention(carl)))],
          ["anna", remove(1)],
        ),
      }),
    ).toEqual(["carl<2"]);
    expect(
      told(
        log(
          [paragraph("a", mention(carl))],
          ["anna", add(paragraph("b", mention(carl)))],
          ["ben", add(paragraph("c", mention(carl)))],
          ["anna", remove(0)],
        ),
      ),
    ).toEqual(["carl<2"]);
  });

  it("counts a silent change without telling, but not what others added", () => {
    const page = log(
      [],
      ["anna", add(paragraph("a", mention(dora)))],
      ["ben", add(paragraph("b", mention(carl))), "silent"],
      ["ben", write],
    );
    expect(told(page)).toEqual(["dora<1"]);
    expect(count(page).counts).toEqual({ [carl]: 1, [dora]: 1 });
    // What a restored version took away is new when somebody writes it again.
    expect(
      told(
        log(
          [paragraph("a", mention(carl))],
          ["ben", remove(0), "silent"],
          ["anna", add(paragraph("b", mention(carl)))],
        ),
      ),
    ).toEqual(["carl<2"]);
  });

  it("goes on from what was counted", () => {
    const page = log(
      [],
      ["anna", add(paragraph("a", mention(carl)))],
      ["ben", add(paragraph("b", mention(carl)))],
    );
    expect(told({ ...page, revision: 1, counts: { [carl]: 1 } })).toEqual([
      "carl<2",
    ]);
    // The log was shortened: nobody is told of what cannot be told apart any more.
    const doc = loadDoc([page.start.state, page.updates[0]!]);
    const shortened = {
      ...page,
      start: { revision: 1, state: Y.encodeStateAsUpdate(doc) },
      updates: page.updates.slice(1),
      actors: ["ben"],
      counts: {},
    };
    expect(told(shortened)).toEqual(["carl<2"]);
    // It named two then, one of which is gone since.
    expect(told({ ...shortened, counts: { [carl]: 2 } })).toEqual([]);
  });

  it("takes the text a task came with as new", () => {
    const description = `Hallo :mention[Carl]{account="${carl}"}, \`:mention[x]{account="${dora}"}\``;
    const input = { revision: -1, counts: {}, silent: [], actors: [] };
    const fresh = { ...input, start: { text: description }, updates: [] };
    expect(told(fresh)).toEqual(["carl<0"]);
    const [state] = stored(description).updates;
    expect(told({ ...fresh, start: { revision: 0, state: state! } })).toEqual([
      "carl<0",
    ]);
    // Of a task that was there before nothing is known.
    expect(told({ ...fresh, revision: 0, counts: null })).toEqual([]);
  });

  it("ignores what no account can have and what is not shown", () => {
    const page = log(
      [],
      [
        "anna",
        add(paragraph("a", mention("k-1")), {
          type: "strange",
          attrs: { id: id("b") },
          content: [paragraph("c", mention(carl))],
        }),
      ],
    );
    expect(count(page)).toMatchObject({ counts: {}, mentions: [] });
  });

  it("refuses bytes that are no page", () => {
    const start = { revision: 0, state: Uint8Array.of(1, 2, 3) };
    expect(countMentions({ ...log([]), start })).toEqual({
      ok: false,
      error: { code: "invalid_state" },
    });
  });
});
