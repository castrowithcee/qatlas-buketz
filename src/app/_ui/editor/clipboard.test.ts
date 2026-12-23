// @vitest-environment happy-dom
import { NodeSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canonical } from "@/lib/pages/format/canonical";
import { examplePage } from "@/lib/pages/format/example-page";
import {
  block,
  closeEditors,
  item,
  list,
  openEditor,
  p,
  table,
} from "./test-editor";

afterEach(closeEditors);

/** What this HTML becomes in an empty page. */
function pasted(html: string) {
  const editor = openEditor([p()]);
  editor.paste({ html });
  return { outline: editor.outline(), notices: editor.onNotice.mock.calls };
}
const plain = (content: unknown[]) =>
  JSON.parse(
    JSON.stringify(content)
      .replace(/"id":"[^"]+",?/g, "")
      .replaceAll(',"attrs":{}', ""),
  ) as unknown;
const idsIn = (content: unknown[]) =>
  JSON.stringify(content).match(/"id":"[^"]+"/g) ?? [];

describe("HTML from the web", () => {
  it("keeps structure and marks, and drops the foreign look", () => {
    const { outline, notices } = pasted(`<html><head><style>p{color:red}</style>
      </head><body><!--StartFragment-->
      <div class="post"><h1 style="color:#123">Titel</h1>
      <p style="font-family:Arial">Ein <b>fettes</b> <span style="font-weight:700;color:red">und</span>
      <span style="font-style:italic">schräges</span> Wort, <a href="https://a.de/x" onclick="x()">Link</a>.</p>
      <script>alert(1)</script>
      <ul><li>eins<ul><li>innen</li></ul></li><li>zwei</li></ul>
      <ol start="4"><li><p>vier</p></li></ol>
      <blockquote><p>Zitat</p></blockquote>
      <pre><code>a
  b</code></pre><hr></div><!--EndFragment--></body></html>`);
    expect(outline).toBe(
      [
        'h1("Titel")',
        'p("Ein " "fettes"~bold " " "und"~bold " " "schräges"~italic " Wort, " "Link"~link ".")',
        'ul(li(p("eins") ul(li(p("innen")))) li(p("zwei")))',
        'ol[start=4](li(p("vier")))',
        'quote(p("Zitat"))',
        'code("a\\n  b")',
        "hr()",
      ].join(" "),
    );
    expect(notices).toEqual([]);
  });

  it("allows no address and no colour that the format does not", () => {
    const { outline } = pasted(
      `<p><a href="javascript:alert(1)">Klick</a><span data-mark="color" data-color="red;x">bunt</span></p>`,
    );
    expect(outline).toBe('p("Klickbunt")');
  });

  it("makes a link or a description of a picture, and says so", () => {
    const { outline, notices } = pasted(
      `<p>Hier <img src="https://a.de/b.png" alt="Hafen"> und
        <img src="data:image/png;base64,AAAA"> und <img src="file:///C:/x.png" alt="Turm">
        <img src="https://a.de/pixel" width="1" height="1"></p>`,
    );
    expect(outline).toContain('"Hafen"~link " und Bild und Turm');
    expect(notices).toHaveLength(1);
    expect(notices[0]![0]).toContain("Bilder");
  });

  it("divides joined cells and fills up short rows", () => {
    const { outline } = pasted(`<table><thead>
      <tr><th colspan="2">Kopf</th><th>C</th></tr></thead><tbody>
      <tr><td rowspan="2"><p>a</p><p>b</p></td><td>1</td><td><ul><li>x</li><li>y</li></ul></td></tr>
      <tr><td>2</td></tr></tbody></table>`);
    expect(outline).toBe(
      'table(tr(th("Kopf") th() th("C")) tr(td("a" br() "b") td("1") td("x" br() "y")) tr(td() td("2") td()))',
    );
  });

  it("turns a table in a cell into text and one for the layout into its content", () => {
    const { outline } = pasted(`<table><tr><td><h2>Brief</h2>
      <table><tr><td>a</td><td><table><tr><td>1</td><td>2</td></tr></table></td></tr></table>
      </td></tr></table>`);
    expect(outline).toBe('h2("Brief") table(tr(td("a") td("1 | 2")))');
  });

  it("reads tasks and sections that open", () => {
    const { outline } = pasted(`<ul>
      <li><input type="checkbox" checked> fertig</li><li><input type="checkbox"> offen</li></ul>
      <details><summary>Mehr <b>dazu</b></summary><p>Inhalt</p></details>`);
    expect(outline).toBe(
      'tasks(task[checked=true](p("fertig")) task(p("offen"))) details(title("Mehr " "dazu"~bold) content(p("Inhalt")))',
    );
  });

  it("survives what only looks like a block of an editor", () => {
    const { outline } = pasted(
      `<ul data-type="taskList"><li data-type="taskItem"><label><input type="checkbox"></label><div>a</div></li></ul>
       <pre data-type="codeBlock">x</pre><div data-type="callout" data-attrs="{">y</div>
       <span data-type="mention" data-id="1">@Anna</span>`,
    );
    for (const it of ["a", "x", "y", "@Anna"]) expect(outline).toContain(it);
  });
});

describe("HTML from Word", () => {
  const line = (level: number, marker: string, text: string) =>
    `<p class=MsoListParagraph style='margin-left:36pt;mso-list:l0 level${level} lfo1'><![if !supportLists]><span
      style='font-family:Symbol'><span style='mso-list:Ignore'>${marker}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp; </span></span></span><![endif]>${text}<o:p></o:p></p>`;
  const word = (body: string) =>
    `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body lang=DE>${body}</body></html>`;

  it("reads its lists, which are only paragraphs", () => {
    const { outline } = pasted(
      word(
        `<p class=MsoNormal><b>Plan</b><o:p></o:p></p><p class=MsoNormal><o:p>&nbsp;</o:p></p>` +
          line(1, "·", "eins") +
          line(2, "o", "innen") +
          line(1, "·", "zwei") +
          `<p class=MsoNormal>Dann:</p>` +
          line(1, "3.", "drei") +
          line(2, "a)", "klein") +
          line(1, "4.", "vier"),
      ),
    );
    expect(outline).toBe(
      'p("Plan"~bold) ul(li(p("eins") ul(li(p("innen")))) li(p("zwei"))) p("Dann:") ol[start=3](li(p("drei") ol(li(p("klein")))) li(p("vier")))',
    );
  });
});

describe("Markdown as text", () => {
  it("becomes the blocks it stands for", async () => {
    const editor = openEditor([p()]);
    expect(
      editor.paste({
        text: "# Titel\r\n\r\n- [x] fertig\n- [ ] offen\n\n:::callout{kind=tip}\nEin **Tipp**\n:::\n\n| a | b |\n|---|---|\n| 1 | 2 |\n",
      }),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(editor.outline()).toBe(
        'h1("Titel") tasks(task[checked=true](p("fertig")) task(p("offen"))) callout[kind=tip](p("Ein " "Tipp"~bold)) table(tr(th("a") th("b")) tr(td("1") td("2")))',
      ),
    );
    editor.undo();
    expect(editor.outline()).toBe("p()");
  });

  it("goes into a line without a new block", async () => {
    const editor = openEditor([p("ab")]);
    editor.editor.commands.setTextSelection(2);
    editor.paste({ text: "ein **fettes** Wort" });
    await vi.waitFor(() =>
      expect(editor.outline()).toBe('p("aein " "fettes"~bold " Wortb")'),
    );
    editor.paste({ text: "1. Januar" });
    await vi.waitFor(() =>
      expect(editor.outline()).toContain('" Wort1. Januarb"'),
    );
  });

  it("is left alone in other text, with Shift and in code", () => {
    const editor = openEditor([p()]);
    editor.paste({ text: "eins\nzwei * drei" });
    expect(editor.outline()).toBe('p("eins") p("zwei * drei")');
    const shift = openEditor([p()]);
    shift.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", { key: "V", shiftKey: true, ctrlKey: true }),
    );
    shift.paste({ text: "# a" });
    expect(shift.outline()).toBe('p("# a")');
    const code = openEditor([block("codeBlock", "a", {}, "x")]);
    code.select("x");
    code.paste({ text: "# a\n\tb\n", html: "<h1>a</h1>" });
    expect(code.outline()).toBe('code("# a\\n\\tb\\nx")');
  });
});

describe("blocks of a page", () => {
  it("come back from the clipboard as they were, with other IDs", async () => {
    const content = canonical(examplePage()).content!;
    const editor = openEditor([...content, p()], async (targets) =>
      targets.map((it) => ({ ...it, title: "Titel" })),
    );
    editor.editor.commands.selectAll();
    const data = editor.copy();
    editor.editor.commands.focus("end");
    editor.paste(data);
    await vi.waitFor(() =>
      expect(editor.page().length).toBeGreaterThan(content.length + 1),
    );
    const page = editor.page();
    const half = page
      .slice(content.length)
      .filter(({ type, content: inside }) => type !== "paragraph" || inside);
    const first = page
      .slice(0, content.length)
      .filter(({ type, content: inside }) => type !== "paragraph" || inside);
    expect(plain(half)).toEqual(plain(first));
    expect(new Set(idsIn(page)).size).toBe(idsIn(page).length);
    expect(editor.onNotice).not.toHaveBeenCalled();
  });

  it("copy a block that is only shown, known or not", () => {
    const poll = block("poll", "poll", { options: [1, { a: 2 }] }, p("Ja"));
    const editor = openEditor([poll, p("x")]);
    editor.view.dispatch(
      editor.view.state.tr.setSelection(
        NodeSelection.create(editor.view.state.doc, 0),
      ),
    );
    const data = editor.copy();
    editor.editor.commands.focus("end");
    editor.paste(data);
    const page = editor.page();
    expect(plain([page[2]])).toEqual(plain([poll]));
    expect(page[2]!.attrs!.id).not.toBe(poll.attrs!.id);
  });

  it("says when the page does not know a block, and keeps its text", () => {
    const poll = block("poll", "poll", { options: [1] }, p("Ja"));
    const from = openEditor([poll]);
    from.editor.commands.selectAll();
    const editor = openEditor([p()]);
    editor.paste(from.copy());
    expect(editor.outline()).toBe('p("Ja")');
    expect(editor.onNotice).toHaveBeenCalledOnce();
  });

  it("puts nothing in that the author does not see: the service would end the connection", async () => {
    const image = block("image", "image", { file: "geheim" });
    const seen = block("file", "file", { file: "offen" });
    const from = openEditor([image, seen]);
    from.editor.commands.selectAll();
    const editor = openEditor([p()], async () => [
      { kind: "file", id: "offen", title: "Plan" },
    ]);
    editor.paste(from.copy());
    await vi.waitFor(() =>
      expect(editor.outline()).toBe(
        'p("Keine Berechtigung") file[file=offen]()',
      ),
    );
    expect(editor.onNotice.mock.calls[0]![0]).toContain("nicht sehen");
  });
});

describe("a place that takes no blocks", () => {
  it("gets the text of them", () => {
    const html =
      "<h2>a</h2><ul><li>b</li></ul><table><tr><td>c</td><td>d</td></tr></table>";
    const cell = openEditor([table(["x"], ["y"])]);
    cell.select("y");
    cell.paste({ html });
    expect(cell.outline()).toBe(
      'table(tr(th("x")) tr(td("a" br() "b" br() "c | dy")))',
    );
    const title = openEditor([
      block(
        "details",
        "a",
        {},
        block("detailsSummary", null, {}, "t"),
        block("detailsContent", null, {}, p("x")),
      ),
    ]);
    title.select("t");
    title.paste({ html });
    expect(title.outline()).toContain('title("a b c | dt")');
  });

  it("takes nothing at all rather than a part", () => {
    const content = [
      block("poll", "poll", { options: [1] }),
      table(["x"], ["y"]),
    ];
    const editor = openEditor(content);
    editor.view.dispatch(
      editor.view.state.tr.setSelection(
        NodeSelection.create(editor.view.state.doc, 0),
      ),
    );
    const data = editor.copy();
    editor.select("y");
    editor.paste(data);
    expect(editor.page()).toEqual(content);
    expect(editor.onNotice.mock.calls[0]![0]).toContain("nur Text");
  });

  it("does not lose a table in an item or in the middle of a text", () => {
    const html = "<table><tr><td>c</td><td>d</td></tr></table>";
    const editor = openEditor([list("bulletList", item("ab")), p("cd")]);
    editor.editor.commands.setTextSelection(editor.placeOf("ab") + 1);
    editor.paste({ html });
    editor.editor.commands.setTextSelection(editor.placeOf("cd") + 1);
    editor.paste({ html });
    expect(editor.outline().match(/table/g)).toHaveLength(2);
    expect(editor.outline().replace(/[^abcd]|td|table|br|ul|li/g, "")).toMatch(
      /a.*b.*c.*d/,
    );
  });
});

describe("too much", () => {
  const quotes = (count: number) =>
    "<blockquote>".repeat(count) + "<p>x</p>" + "</blockquote>".repeat(count);

  it("is refused as a whole, with the reason", () => {
    const editor = openEditor([p("a")]);
    editor.paste({ html: quotes(12) });
    expect(editor.onRefused).toHaveBeenCalledWith("too_deep");
    editor.paste({ html: "<p>x</p>".repeat(5_001) });
    expect(editor.onRefused).toHaveBeenLastCalledWith("too_many_blocks");
    editor.paste({ html: `<p>${"ä".repeat(450_000)}</p>` });
    expect(editor.onRefused).toHaveBeenLastCalledWith("change_too_large");
    expect(editor.outline()).toBe('p("a")');
    editor.paste({ html: quotes(8) });
    expect(editor.onRefused).toHaveBeenCalledTimes(3);
    expect(editor.outline()).toContain('p("x');
  });

  it("does not grow a table without end", () => {
    const { outline } = pasted(
      `<table><tr><td colspan="99999999" rowspan="9999">a</td><td>b</td></tr><tr><td>c</td></tr></table>`,
    );
    expect(outline).toBe('table(tr(td("a") td("b")) tr(td("c") td()))');
  });

  it("says that files cannot be pasted yet", () => {
    const editor = openEditor([p()]);
    expect(editor.paste({ files: [new File(["x"], "x.png")] })).toBe(true);
    expect(editor.onNotice).toHaveBeenCalledOnce();
  });
});
