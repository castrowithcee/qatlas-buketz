import { expect, it } from "vitest";
import { applyMarkdown } from "./apply";
import { assignBlockIds } from "./ids";
import { createRandom } from "./random-page";
import type { Page } from "./types";

const WORDS =
  "der die und ist nicht mit für Projekt Aufgabe Seite Termin Kunde Plan Ziel prüfen liefern lesen neu alt heute Woche".split(
    " ",
  );

function texts(count: number, seed: number): string[] {
  const random = createRandom(seed);
  const word = () => WORDS[Math.floor(random() * WORDS.length)]!;
  return Array.from({ length: count }, () =>
    Array.from({ length: 12 }, word).join(" "),
  );
}

/** Milliseconds of this process, which a busy machine changes less than those on the clock. */
function measure(before: string[], after: string[]): number {
  const base = assignBlockIds({
    formatVersion: 1,
    type: "doc",
    content: before.map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    })),
  }) as unknown as Page;
  const markdown = after.join("\n\n");
  const start = process.cpuUsage();
  const result = applyMarkdown({ base, markdown });
  const { user } = process.cpuUsage(start);
  expect(result.ok).toBe(true);
  return user / 1_000;
}

it("changes one of 2,000 blocks quickly", () => {
  const before = texts(2_000, 1);
  const after = before.with(1_000, `${before[1_000]} geändert`);
  measure(before.slice(0, 200), after.slice(0, 200));
  // The goal is two seconds, and it takes about half a second. The rest is for a busy machine.
  expect(measure(before, after)).toBeLessThan(4_000);
}, 30_000);

it("takes no more than in proportion for a page written anew", () => {
  const once = measure(texts(1_250, 2), texts(1_250, 3));
  const time = measure(texts(5_000, 4), texts(5_000, 5));
  // Generous, because garbage collection and a busy machine count as well.
  expect(time).toBeLessThan(6 * once + 3_000);
}, 60_000);
