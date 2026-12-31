import { describe, expect, it } from "vitest";
import { findAgentMentions, findMentions } from "./mentions";
import { mentionDirective, mentionMarkdown, mentionedAccount } from "./rules";

const a = "0b8f4c1e-6d0a-4a55-9b1c-2f6f3f0f8a01";
const b = "0b8f4c1e-6d0a-4a55-9b1c-2f6f3f0f8a02";
const mention = (id: string, name = "Anna") =>
  `[@${name}](qatlas-one:account/${id})`;

describe("mentions in Markdown", () => {
  it("are inline links to an account, each account once", () => {
    expect(
      findMentions(
        `> - **${mention(a)}** und ${mention(b)}\r\n\r\n${mention(a.toUpperCase(), "Chef")}`,
      ),
    ).toEqual([a, b]);
  });

  it("are of an agent with an address of its own", () => {
    const text = `${mention(a)} [@Bote](qatlas-one:agent/${b.toUpperCase()}) \`[@x](qatlas-one:agent/${a})\` :mention[y]{account="${a}"}`;
    expect(findAgentMentions(text)).toEqual([b]);
    expect(findMentions(text)).toEqual([a]);
  });

  it("are found in everything that is shown formatted", () => {
    expect(
      findMentions(
        `| Wer |\n| --- |\n| ${mention(a)} |\n\n- [ ] :u[${mention(b)}]`,
      ),
    ).toEqual([a, b]);
  });

  it("are found as pages and descriptions write them", () => {
    expect(
      findMentions(
        `:mention[Anna]{account="${a.toUpperCase()}"} \`:mention[x]{account="${b}"}\` :mention[y]{account="b"}`,
      ),
    ).toEqual([a]);
  });

  it("are none in code, as an image, escaped or without an id", () => {
    for (const text of [
      "Hallo @Anna",
      `\`${mention(a)}\``,
      `\`\`\`\n${mention(a)}\n\`\`\``,
      `    ${mention(a)}`,
      `!${mention(a)}`,
      `\\${mention(a)}`,
      `<!-- ${mention(a)} -->`,
      `qatlas-one:account/${a}`,
      mention("anna"),
      `[@Anna](https://example.com/qatlas-one:account/${a})`,
    ]) {
      expect(findMentions(text), text).toEqual([]);
    }
  });

  it("carry any name", () => {
    for (const name of ["A](x) [b", "`c`", "\\", "<b>&amp;*_~", "a\nb"]) {
      for (const write of [mentionMarkdown, mentionDirective]) {
        expect(findMentions(write({ id: a, name })), name).toEqual([a]);
      }
    }
  });

  it("do not make a hostile text expensive", () => {
    const started = performance.now();
    for (const part of ["*[", "<!--", "[a]("]) {
      expect(findMentions(mention(a) + part.repeat(12_000))).toEqual([]);
    }
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("know the account of an address", () => {
    expect(mentionedAccount(`qatlas-one:account/${a.toUpperCase()}`)).toBe(a);
    expect(mentionedAccount(`qatlas-one:account/${a}/x`)).toBeNull();
    expect(mentionedAccount(`https://example.com/${a}`)).toBeNull();
  });
});
