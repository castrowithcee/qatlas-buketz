import { describe, expect, it } from "vitest";
import { createRandom, randomPage } from "../format/random-page";
import type { Page, UnknownNode } from "../format/types";
import { pageToMarkdown } from "../format/write";
import {
  blocksFrom,
  blocksOf,
  edit,
  sendBoth,
  stored,
  textOf,
} from "./test-description";
import { contentOf, nodesIn } from "./test-page";
import { isTextOf } from "./text-output";

type Random = () => number;

/** As authors spell what canonical Markdown spells in another way. */
const PARTS = [
  "* a\n* b\n    * tief\n* c",
  "Titel\n===",
  "Text\nmit Umbruch  \nund mehr",
  "A|B\n-|:-:\n1|2\n 3 | 4",
  "<div>\n  <b>x</b>\n</div>",
  "[d]: https://example.org/d",
  "Siehe [Link][d] und __fett__",
  "    code\n      mehr",
  "> Zitat\nohne Zeichen",
  "1) eins\n1) zwei\n1) drei",
  "Text[^1]\n\n[^1]: Fuß",
  ":::x\nnein\n:::",
  "***",
  "+ [ ] offen\n+ [X] zu",
  "~~~\ncode\n~~~",
  "# H\nText direkt",
  "- a\n\n  zweiter\n- b",
];

function randomText(random: Random): string {
  const parts = Array.from({ length: 2 + Math.floor(random() * 7) }, () =>
    random() < 0.6
      ? PARTS[Math.floor(random() * PARTS.length)]!
      : pageToMarkdown(randomPage(random, "text"))
          .split("\n\n")
          .slice(0, 3)
          .join("\n\n"),
  );
  const text = parts.join(random() < 0.8 ? "\n\n" : "\n\n\n");
  return random() < 0.2 ? text.replaceAll("\n", "\r\n") : text;
}

/** Changes a few places and leaves words with this name there. */
function change(random: Random, page: Page, name: string) {
  const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)]!;
  for (let n = 0; n < 1 + random() * 2; n++) {
    const word = `${name}${n}w`;
    const blocks = [...contentOf(page)];
    const place = Math.floor(random() * blocks.length);
    const texts = nodesIn(page).filter(({ text }) => text);
    const lists = nodesIn(page).filter(
      (node) => /List$|^table$/.test(node.type) && contentOf(node).length > 1,
    );
    const step = random();
    if (step < 0.5 && texts.length > 0) {
      const node = pick(texts);
      const characters = Array.from(node.text!);
      const at = Math.floor(random() * (characters.length + 1));
      node.text = characters.toSpliced(at, 0, word).join("");
    } else if (step < 0.7) {
      const added = pick([word, `- ${word}\n- b`, `# ${word}`, `1. ${word}`]);
      blocks.splice(place, 0, ...blocksFrom(added, `${name}${n}`));
    } else if (step < 0.85) blocks.splice(place, 1);
    else if (lists.length > 0) {
      const { content } = pick(lists) as { content: UnknownNode[] };
      content.splice(1 + Math.floor(random() * (content.length - 1)), 1);
    }
    page.content = blocks as Page["content"];
  }
}

const seeds = Array.from({ length: 250 }, (_, seed) => seed);

describe("random descriptions", () => {
  it("give a text that reads as their blocks", () => {
    const failed = seeds.filter((seed) => {
      const random = createRandom(seed);
      const start = stored(randomText(random));
      const { source } = edit(start, (page) => change(random, page, "A"));
      return !isTextOf(textOf(source), blocksOf(source).page);
    });
    expect(failed).toEqual([]);
  });

  it("keep what two authors have written", () => {
    let joined = 0;
    const failed = seeds.filter((seed) => {
      const random = createRandom(1_000 + seed);
      const text = randomText(random);
      const [a, b] = ["A", "B"].map((name) =>
        textOf(edit(stored(text), (page) => change(random, page, name)).source),
      );
      if (a === text || b === text) return false;
      const result = sendBoth(text, a!, b!);
      if (!("stored" in result)) {
        return !result.ok && result.error.code !== "block_conflict";
      }
      joined++;
      const words = [...a!.matchAll(/A\dw/g), ...b!.matchAll(/B\dw/g)];
      return (
        textOf(result.stored) !== result.text ||
        !isTextOf(result.text, blocksOf(result.stored).page) ||
        words.some(([word]) => result.text.split(word!).length !== 2)
      );
    });
    expect(failed).toEqual([]);
    expect(joined).toBeGreaterThan(150);
  });
});

it("changes a line of 100,000 characters in time", () => {
  const line = (n: number) => `* Eintrag ${n} mit __etwas__ Text\n`;
  const lines = Array.from({ length: 1_500 }, (_, n) => line(n)).join("");
  const text = `${lines}\n${"Wort und mehr\n".repeat(4_500)}`.slice(0, 100_000);
  const start = process.cpuUsage();
  const [a, b] = [70, 1_400].map((n) =>
    text.replace(`Eintrag ${n} `, `Eintrag ${n} neu `),
  );
  const result = sendBoth(text, a!, b!);
  expect(result).toMatchObject({
    ok: true,
    text: a!.replace("Eintrag 1400 ", "Eintrag 1400 neu "),
  });
  // Two writes and their merge take about three seconds. The rest is for a busy machine.
  expect(process.cpuUsage(start).user / 1_000).toBeLessThan(20_000);
});
