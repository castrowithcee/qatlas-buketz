import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { COMMENT_MAX_LENGTH, DESCRIPTION_MAX_LENGTH } from "@/lib/tasks/rules";
import { SafeMarkdown } from "./markdown";

const html = (text: string) =>
  renderToStaticMarkup(<SafeMarkdown>{text}</SafeMarkdown>);

const inFull = (text: string) =>
  text.replaceAll("<", "&lt;").replaceAll(">", "&gt;");

describe("SafeMarkdown", () => {
  it.each(["*[", "<!--"])("shows hostile text in full and fast: %s", (part) => {
    for (const length of [COMMENT_MAX_LENGTH, DESCRIPTION_MAX_LENGTH]) {
      const text = part.repeat(length / part.length);
      const start = process.cpuUsage();
      const shown = html(text);
      expect(process.cpuUsage(start).user / 1_000).toBeLessThan(1_000);
      expect(shown).toContain(inFull(text));
    }
  });

  it("shows a text beyond a limit as it is, with its line breaks", () => {
    const text = "> a <b>\n\nb\n\n".repeat(8_000);
    expect(html(text)).toContain(
      `<p class="whitespace-pre-wrap">${inFull(text)}</p>`,
    );
  });

  it("shows usual text as Markdown", () => {
    const shown = html(
      "# Titel\r\n\r\n- *eins*\r\n- `zwei`\r\n\r\n> Zitat\r\n\r\n<b>x</b> ![Bild](https://a.example/b.png)",
    );
    expect(shown).toContain("<h1>Titel</h1>");
    expect(shown).toContain("<li><em>eins</em></li>");
    expect(shown).toContain("<li><code>zwei</code></li>");
    expect(shown).toContain("<blockquote>\n<p>Zitat</p>\n</blockquote>");
    expect(shown).toContain('href="https://a.example/b.png"');
    expect(shown).not.toMatch(/<b>|<img/);
  });

  it("shows tables and task lists, also a task without text", () => {
    const shown = html(
      "| a | b |\n| :-- | --: |\n| 1 | 2 |\n\n- [x] fertig\n- [ ]",
    );
    expect(shown).toContain('role="region" aria-label="Tabelle"');
    expect(shown).toMatch(/<td style="text-align:right"[^>]*>2<\/td>/);
    expect(shown).toMatch(/aria-label="Erledigt"[^>]*checked=""\/> fertig/);
    expect(shown).toContain('aria-label="Offen"');
    expect(shown).not.toContain("[ ]");
  });

  it("shows what the editor writes beyond usual Markdown", () => {
    const shown = html(
      [
        ':u[unter] :color[bunt]{text="red" background="blue"} a:br[]b',
        ':::style{color="green" align="center"}\nmittig\n:::',
        '- [ ] :style[rot]{color="red"}',
        "::blank",
        ':ref[Seite]{page="abc"} :web[Web]{href="https://a.example"} :code[x]',
        ':::table{widths="120"}\n| c |\n| --- |\n| d |\n:::',
      ].join("\n\n"),
    );
    expect(shown).toContain("<u>unter</u>");
    expect(shown).toContain(
      '<span data-color="red" data-background="blue">bunt</span>',
    );
    expect(shown).toContain("a<br/>");
    expect(shown).toContain(
      '<p data-color="green" data-align="center">mittig</p>',
    );
    expect(shown).toContain('<span data-color="red">rot</span>');
    expect(shown).toContain("<p><br/>");
    expect(shown).toMatch(/Seite <a href="https:\/\/a.example"[^>]*>Web<\/a>/);
    expect(shown).toContain("<code>x</code>");
    expect(shown).toContain("<table");
    expect(shown).not.toMatch(
      /:(u|color|br|style|ref|web|code|blank|table)\b|:::/,
    );
  });

  it("passes on no style, value, address or HTML of the author", () => {
    const shown = html(
      [
        ':color[a]{text="red;x:y" style="x" onclick="y"}',
        ':::style{color="url(x)" class="fixed"}\nb\n:::',
        ':web[c]{href="javascript:alert(1)"}',
        '<img src="https://a.example/x.png"><span style="x">d</span>',
        "![e](https://a.example/e.png)",
        ':::table\n<iframe src="x"></iframe>\n:::',
      ].join("\n\n"),
    );
    expect(shown).not.toMatch(/<img|<iframe|<span style|javascript:/);
    // In an element, not in the text that shows what was written.
    expect(shown).not.toMatch(
      /<[^>]* (style|onclick|data-\w+)="(?!true)|fixed/,
    );
  });

  it("leaves what it does not know readable", () => {
    const shown = html(
      "Um 10:30 :nix[x]{a=b} :unsupported[weg]\n\n:::callout\nText\n:::\n\nNote[^1]\n\n[^1]: Fuß",
    );
    for (const part of [
      "10:30",
      ":nix[x]{a=b}",
      ":unsupported[weg]",
      ":::callout\nText\n:::",
      "Note[^1]",
      "[^1]: Fuß",
    ]) {
      expect(shown).toContain(part);
    }
  });

  it("names a mentioned account and keeps a mention in a table", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const shown = renderToStaticMarkup(
      <SafeMarkdown mentions={{ [id]: "Anna" }}>
        {`| [@x](qatlas-one:account/${id}) |\n| --- |\n| :mention[y]{account="${id}"} |`}
      </SafeMarkdown>,
    );
    expect(shown.match(/@Anna/g)).toHaveLength(2);
  });

  it("shows the mention of an agent as its text, not as a link", () => {
    const shown = html(
      "[@Bote](qatlas-one:agent/00000000-0000-4000-8000-000000000001)",
    );
    expect(shown).toContain("@Bote");
    expect(shown).not.toContain("<a");
  });

  it("names an account that a description mentions only to who may see it", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const show = (title: string | null) =>
      renderToStaticMarkup(
        <SafeMarkdown
          titles={title === null ? [] : [{ kind: "account", id, title }]}
        >
          {`:mention[Person]{account="${id.toUpperCase()}"}`}
        </SafeMarkdown>,
      );
    expect(show("Anna")).toContain("@Anna</span>");
    expect(show(null)).toContain("<p>Person</p>");
  });

  it("shows a table that would grow beyond the limit as text", () => {
    const text = `${"|a".repeat(200)}|\n${"|-".repeat(200)}|\n${"|b\n".repeat(200)}`;
    expect(html(text)).not.toContain("<table");
  });
});

describe("a reference", () => {
  it("shows what the reader may see instead of the text of the source", () => {
    const shown = renderToStaticMarkup(
      <SafeMarkdown
        titles={[{ kind: "task", id: "a", title: "Bauen", status: "Offen" }]}
      >
        {':ref[alt]{task="a"} und :ref[geheim]{page="b"}'}
      </SafeMarkdown>,
    );
    expect(shown.replace(/<[^>]*>/g, "")).toBe(
      "Bauen Offen und Keine Berechtigung",
    );
  });
});

describe("chips", () => {
  const icon =
    "/api/v1/workspaces/11111111-1111-4111-8111-111111111111/link-previews/22222222-2222-4222-8222-222222222222/icon";
  const href = "https://example.org/a";
  const id = "abcdefab-cdef-4abc-8def-abcdefabcdef";

  it("shows icon, stored title and host, and loads no foreign picture", () => {
    const shown = renderToStaticMarkup(
      <SafeMarkdown
        previews={[
          {
            href,
            id: "p",
            status: "ready",
            reason: null,
            reloading: false,
            fetchedOn: null,
            title: "Gespeichert",
            description: null,
            siteName: null,
            image: null,
            icon,
          },
        ]}
      >{`:web{href="${href}"} ![x](https://a.example/b.png)`}</SafeMarkdown>,
    );
    expect(shown).toContain(`src="${icon}"`);
    expect(shown).toContain("Gespeichert");
    expect(shown).toContain('data-tip="example.org"');
    expect(shown).toContain('data-kind="web"');
    expect(shown).toContain('rel="noopener noreferrer nofollow"');
    expect(shown).not.toContain('<img src="https:');
  });

  it("links a reference within the instance in the same tab", () => {
    const shown = renderToStaticMarkup(
      <SafeMarkdown
        titles={[{ kind: "page", id, title: "Ziel", href: "/workspaces/x" }]}
      >{`:ref[t]{page="${id}"}`}</SafeMarkdown>,
    );
    expect(shown).toContain(
      '<a href="/workspaces/x" class="underline">Ziel</a>',
    );
    expect(shown).not.toContain("target=");
  });

  it("have the symbol of what they name, but not of what is hidden", () => {
    const show = (title: string | null) =>
      renderToStaticMarkup(
        <SafeMarkdown
          titles={[
            {
              kind: "page",
              id,
              title,
              symbol: { icon: "wine", color: "#4a7fe0", imageId: null },
            },
          ]}
        >{`:ref[t]{page="${id}"}`}</SafeMarkdown>,
      );
    expect(show("Ziel")).toMatch(
      /data-symbol=""><svg [^>]*data-part="symbol"[^>]*><use href="[^"]*#wine">/,
    );
    expect(show(null)).not.toContain("symbol");
  });
});

describe("a short id", () => {
  const href = "/workspaces/w/projekte/p/aufgaben/t";
  const show = (text: string, shown = true) =>
    renderToStaticMarkup(
      <SafeMarkdown
        titles={[
          ...(shown
            ? [
                {
                  kind: "short_id" as const,
                  id: "WEB-12",
                  title: "<i>Bauen</i>",
                  href,
                  status: "Offen",
                  statusColor: "blue" as const,
                  statusMark: "open" as const,
                },
              ]
            : []),
          { kind: "task", id: "a", title: "Nach WEB-12", href: "/a" },
        ]}
      >
        {text}
      </SafeMarkdown>,
    );
  const link = `<a href="${href}" data-tip="&lt;i&gt;Bauen&lt;/i&gt; · Offen" aria-description="&lt;i&gt;Bauen&lt;/i&gt; · Offen" data-kind="task" data-status="blue" data-mark="open" class="underline">WEB-12</a>`;

  it("is a link to the task, whatever it stands in", () => {
    expect(show("Siehe WEB-12, WEB-13.")).toContain(
      `<p>Siehe ${link}, WEB-13.</p>`,
    );
    expect(show("**WEB-12** _und_ siehe:WEB-12")).toContain(
      `<p><strong>${link}</strong> <em>und</em> siehe:${link}</p>`,
    );
    expect(
      show("# WEB-12\n\n- WEB-12\n\n| WEB-12 |\n| --- |\n| :u[WEB-12] |").split(
        link,
      ),
    ).toHaveLength(5);
  });

  it("stays text in code, links, references, addresses and longer words", () => {
    for (const text of [
      "`WEB-12`",
      "```\nWEB-12\n```",
      "[WEB-12](https://a.example)",
      "https://a.example/WEB-12",
      ["WEB-12", "a.example"].join("@"),
      ':ref[x]{task="a"}',
      "X-**WEB-12**",
      "WEB-12`a`",
      "WEB-12a",
      "2024-12-01",
    ]) {
      expect(show(text), text).not.toContain(href);
    }
  });

  it("is the text it was for who does not see the task", () => {
    expect(show("Siehe WEB-12.", false)).toContain("<p>Siehe WEB-12.</p>");
  });

  it("does not fail for deeply nested marks", () => {
    expect(show(`${"*a ".repeat(3000)}WEB-12`)).toContain("WEB-12");
  });
});
