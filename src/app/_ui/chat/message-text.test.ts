import { describe, expect, it } from "vitest";
import { keepLinks, toMarkdown, toShown, withAddresses } from "./message-text";

const ANNA = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const link = (name: string, id: string) =>
  `[@${name}](qatlas-one:account/${id})`;

describe("a mention in the text of a message", () => {
  it.each([
    "Ohne",
    `Hallo ${link("Anna", ANNA)}, siehst du das?`,
    `${link("Anna \\_x\\_ (neu)", ANNA)} und ${link("Anna", OTHER)}`,
    // Two people of one name must not become one.
    `${link("Anna", ANNA)} und ${link("Anna", OTHER)}`,
  ])("comes back as it was stored: %s", (stored) => {
    expect(toMarkdown(toShown(stored))).toBe(stored);
  });

  it("reads as the name, and is one only where the name stands by itself", () => {
    const { text, people } = toShown(`Hallo ${link("Anna", ANNA)}!`);
    expect(text).toBe("Hallo @Anna!");
    expect(toMarkdown({ text: "@Annabell x@Anna @Anna", people })).toBe(
      `@Annabell x@Anna ${link("Anna", ANNA)}`,
    );
  });
});

const ONE = "https://qatlas-one.test/one";
const TWO = "https://qatlas-one.test/two";
/** Both have the same title. */
const titleOf = (address: string) =>
  [ONE, TWO].includes(address) ? "Preise @Anna" : null;

describe("a title in the text of a message", () => {
  it.each([
    `${ONE} und (${TWO}).`,
    `Siehe ${ONE}\n${link("Anna", ANNA)} ${TWO}, https://example.org`,
    `[Text](${ONE}) <${TWO}> ${ONE}`,
    `\`${ONE}\` x${TWO} ${ONE}/weiter`,
  ])("comes back as the address that was stored: %s", (stored) => {
    expect(toMarkdown(toShown(stored, titleOf))).toBe(stored);
  });

  it("stands for an address that is known, and only for a bare one", () => {
    expect(
      toShown(`${ONE}, [x](${ONE}) <${ONE}> https://example.org`, titleOf).text,
    ).toBe(`Preise @Anna, [x](${ONE}) <${ONE}> https://example.org`);
    expect(toShown(ONE).text).toBe(ONE);
  });

  /** What is sent after a change, `|` being the cursor. */
  function changed(stored: string, change: (text: string) => string) {
    const { text, links } = toShown(stored, titleOf);
    const marked = change(text);
    const caret = marked.indexOf("|");
    const to = marked.replace("|", "");
    return withAddresses(
      to,
      keepLinks(links, text, to, caret < 0 ? to.length + 1 : caret),
    );
  }
  const P = "Preise @Anna";

  it("moves with the text around it, and is a text once it was changed", () => {
    expect(changed(`Zu ${ONE} hin`, (text) => `Neu |${text}`)).toBe(
      `Neu Zu ${ONE} hin`,
    );
    // The same letter as the one it begins with.
    expect(changed(ONE, (text) => `P|${text}`)).toBe(`P${P}`);
    expect(changed(ONE, () => "Preis| @Anna")).toBe("Preis @Anna");
    expect(changed(ONE, () => "Preise neu| @Anna")).toBe("Preise neu @Anna");
    // What goes on right behind it would become a part of the address.
    expect(changed(`${ONE} hin`, () => `${P}hin|`)).toBe(`${P}hin`);
    expect(changed(ONE, () => `${P}, ${P}|`)).toBe(`${ONE}, ${P}`);
  });

  it("is not taken for another one of the same name", () => {
    const both = `${ONE} ${TWO}`;
    expect(changed(both, () => `|${P}`)).toBe(TWO);
    expect(changed(both, () => `${P} |`)).toBe(`${ONE} `);
    // Without a cursor that tells which one is gone, neither is guessed.
    expect(changed(both, () => P)).toBe(P);
  });
});
