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
});
