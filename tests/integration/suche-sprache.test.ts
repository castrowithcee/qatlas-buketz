import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  addComment,
  addFile,
  addTask,
  as,
  find,
  setUp,
  tearDown,
  titles,
} from "./suche-daten";
import { search } from "@/lib/search";

vi.mock("@/lib/db", async () => import("./psql-db"));

// The search language on real objects. Each group of titles has words of its own.
const A = "Rückgabe prüfen";
const B = "Retoure buchen";
const C = "Rückgaben und Retouren";
const D = "Aufgabe";

beforeAll(() => {
  setUp();
  addTask({ title: A, description: "Der Kunde wartet." });
  addTask({ title: B, description: "Der Kunde drängt, siehe Rueckgabe." });
  addTask({ title: C });
  addTask({
    title: D,
    description: "Angebot/Rechnung_2026 an www.firma.test, E-Mail folgt",
  });
  addTask({ title: "Hausaufgaben", description: "Die offene Rechnung" });
  addTask({ title: "Rechnung", description: "ist offene Sache" });
  addTask({ title: "Invoices for companies", description: "running late" });
  addTask({ title: "Café Straße", description: "Größe" });
  const long = addTask({
    title: "Lang",
    description: `${"Fülltext ohne Belang. ".repeat(200)}<b>Nadel</b> im\nHeu ${"und weiter ".repeat(100)}`,
  });
  addComment(long, "Stecknadel gefunden");
  addFile("Ru\u0308cksendung_Mai.pdf"); // Decomposed, as some systems name files.
});
afterAll(tearDown);

describe("each sign", () => {
  it.each<[string, string[]]>([
    // All words, in any form.
    ["Kunde Rückgabe", [A, B]],
    ["Kunden Rückgaben", [A, B]],
    ["Rechnung !offene", [D]],
    // One of several.
    ["Retoure | Café", ["Café Straße", B, C]],
    ["Kunde Retoure|prüfen", [A, B]],
    // Exactly these words.
    ['"offene Rechnung"', ["Hausaufgaben"]],
    ['"OFFENE rechnung"', ["Hausaufgaben"]],
    ['!"offene Rechnung" Rechnung', [D, "Rechnung"]],
    ['"offene Rechnung" | "offene Sache"', ["Hausaufgaben", "Rechnung"]],
    // Exactly this word.
    ["=Rückgabe", [A]],
    ["=Rückgabe !Retoure", [A]],
    ["=Rückgaben", [C]],
    ["Rückgabe !=Rückgabe", [B, C]],
    ["=Ruckgabe", []],
    // Parts of words.
    ["contains:aufgabe", [D, "Hausaufgaben"]],
    ["contains:NADEL", ["Lang", "Lang: Stecknadel gefunden"]],
    ["contains:aufgabe !contains:haus", [D]],
    ["contains:gibtesnicht", []],
    // Only exclusions.
    [
      "!Rückgabe !Lang !contains:nadel !Aufgabe !=pdf !Café !Rechnung !Projekt",
      ["Handbuch", "Invoices for companies"],
    ],
  ])("%s", async (query, expected) => {
    expect(await titles(query)).toEqual([...expected].sort());
  });
});

describe("words", () => {
  it.each<[string, string[]]>([
    ["Aufgaben", [D]],
    ["Hausaufgabe", ["Hausaufgaben"]],
    ["invoice company run", ["Invoices for companies"]],
    ["cafe strasse", ["Café Straße"]],
    ["Rechnungen Angebote", [D]],
    ["firma.test", [D]],
    ["e-mails", [D]],
    ["rücksendung mai", ["Rücksendung_Mai.pdf"]],
    ["pdf", ["Rücksendung_Mai.pdf"]],
    // Words that say nothing do not have to be there, unless there is nothing else.
    ["die Rechnung", [D, "Hausaufgaben", "Rechnung"]],
    ["die", ["Hausaufgaben"]],
    ['"die offene"', ["Hausaufgaben"]],
  ])("%s", async (query, expected) => {
    expect(await titles(query)).toEqual([...expected].sort());
  });

  it.each<[string, string[]]>([
    ["Rehcnung", [D, "Hausaufgaben", "Rechnung"]],
    ["Retuore", [B, C]],
    ["Rükgabe", [A, B, C]],
    ["Hasuaufgaben", ["Hausaufgaben"]],
    ["=Rehcnung", []],
    ['"offene Rehcnung"', []],
    ["Rechnung !Rehcnung", [D, "Hausaufgaben", "Rechnung"]],
  ])("tolerates mistakes in %s", async (query, expected) => {
    expect(await titles(query)).toEqual([...expected].sort());
  });
});

describe("relevance", () => {
  it("puts titles before texts", async () => {
    const { items } = await find("Rechnung");
    expect(items[0]!.title).toBe("Rechnung");
    expect(items).toHaveLength(3);
  });

  it("goes on behind the last hit without gaps or repetitions", async () => {
    const all = (await find("Rechnung | Rückgabe | Kunde | Nadel")).items;
    expect(all.length).toBeGreaterThan(5);
    const paged = [];
    let after = null;
    do {
      const page = await search(as("editor"), {
        text: "Rechnung | Rückgabe | Kunde | Nadel",
        filter: {},
        limit: 2,
        after,
        counts: false,
      });
      expect(page.counts).toBeNull();
      paged.push(...page.items);
      after = page.next;
    } while (after);
    expect(paged).toEqual(all);
  });
});

describe("the excerpt", () => {
  it("shows the first match with its positions and no markup of its own", async () => {
    const hit = (await find("Nadel")).items.find(
      ({ kind }) => kind === "task",
    )!;
    const { text, matches } = hit.excerpt!;
    expect(text).toMatch(/^…/);
    expect(text).toMatch(/…$/);
    expect(text).toContain("<b>Nadel</b> im Heu");
    expect(matches.map(([a, b]) => text.slice(a, b))).toEqual(["Nadel"]);
    expect(hit.titleMatches).toEqual([]);
  });

  it("marks the form that stands there", async () => {
    const [hit] = (await find("Hausaufgabe rechnungen")).items;
    expect(hit!.titleMatches).toEqual([[0, "Hausaufgaben".length]]);
    expect(hit!.excerpt).toEqual({
      text: "Die offene Rechnung",
      matches: [[11, 19]],
    });
  });

  it("names the task of a comment", async () => {
    const [hit] = (await find("Stecknadel")).items;
    expect(hit).toMatchObject({
      kind: "comment",
      title: "Lang",
      titleMatches: [],
      parent: { kind: "task" },
    });
  });
});

describe("input that makes no sense", () => {
  it("is an empty search or finds nothing", async () => {
    expect((await find("   ")).items.length).toBeGreaterThan(5);
    expect(await find("!!! |")).toMatchObject({
      items: [],
      next: null,
      notes: ["stray_operator", "no_terms"],
    });
  });

  it.each([
    "'",
    "\\",
    "a:*",
    "(((",
    "a <-> b",
    "'a' & 'b",
    "ꞌꞌ",
    "=ꞌ",
    "contains:%",
    "contains:_a%",
    "$1",
    "%s %L %1$s",
    "'; DROP TABLE app.task; --",
    "\0",
    "\ud800",
    "日本語 ½",
    "a\\'b",
    '"a|b" | !c | contains:a-b',
    "x".repeat(600),
    "a|".repeat(40),
    "contains:e contains:a !contains:x",
    '"% _"',
    "='\"\\",
    "ß ẞ İ ı",
    "- – …",
    "1e5 -3 +4 0x1F",
  ])("never fails: %j", async (query) => {
    await expect(find(query)).resolves.toBeDefined();
    await expect(
      find(query, "editor", { titleOnly: true }),
    ).resolves.toBeDefined();
  });

  it("does not take a sign for a pattern", async () => {
    expect(await titles("contains:_echnung")).toEqual(
      await titles("contains:echnung"),
    );
  });
});
