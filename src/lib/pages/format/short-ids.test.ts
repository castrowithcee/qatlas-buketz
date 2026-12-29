import { describe, expect, it } from "vitest";
import { listShortIds } from "../collab/targets";
import { cutAtShortIds, findShortIds, MAX_SHORT_IDS } from "./short-ids";

const idsIn = (text: string) =>
  findShortIds([{ text, isPlain: true }]).map(({ id }) => id);

describe("short ids in a text", () => {
  it("are found beside punctuation", () => {
    for (const text of [
      "WEB-12",
      "Siehe WEB-12.",
      "(WEB-12), dann",
      "„WEB-12“",
      "WEB-12: fertig",
      "Bis WEB-12?",
      "–WEB-12–",
    ]) {
      expect(idsIn(text), text).toEqual(["WEB-12"]);
    }
    expect(idsIn("WEB-1/A2-34 und WEB-1\n3D-999999999")).toEqual([
      "WEB-1",
      "A2-34",
      "WEB-1",
      "3D-999999999",
    ]);
  });

  it("are not found in longer words, numbers, small letters and addresses", () => {
    for (const text of [
      "X-WEB-12",
      "WEB-12a",
      "WEB-12-3",
      "aWEB-12",
      "ÄWEB-12",
      "WEB-12ä",
      "_WEB-12",
      "WEB-12_",
      "WEB-12.5",
      "bild.WEB-12",
      "2024-12-01",
      "2024-12",
      "10-12 Uhr",
      "12",
      "#12",
      "web-12",
      "Web-12",
      "W-12",
      "WEBSITE-12",
      "WEB-0",
      "WEB-012",
      "WEB-1234567890",
      "WEB-",
      "WEB 12",
      "https://example.org/WEB-12",
      "https://example.org/?q=WEB-12&x",
      "www.example.org/WEB-12",
      "(example.org/a/WEB-12)",
      "/ordner/WEB-12",
      ["WEB-12", "example.org"].join("@"),
      ["anna.WEB-12", "example.org"].join("@"),
      ["anna", "WEB-12.example"].join("@"),
    ]) {
      expect(idsIn(text), text).toEqual([]);
    }
  });

  it("end where the look of the text changes, and what stands beside counts", () => {
    const plain = (text: string) => ({ text, isPlain: true });
    const code = (text: string) => ({ text, isPlain: false });
    expect(findShortIds([plain("X-"), plain("WEB-12")])).toEqual([]);
    expect(findShortIds([plain("WEB-1"), plain("2")])).toEqual([]);
    expect(findShortIds([code("WEB-12"), plain(" und "), code("A")])).toEqual(
      [],
    );
    expect(findShortIds([code("a "), plain(""), plain("b WEB-12")])).toEqual([
      { id: "WEB-12", run: 2, from: 2, to: 8 },
    ]);
  });

  it("cut the text only where they lead somewhere", () => {
    const runs = [{ text: "a WEB-1, WEB-2 WEB-1", isPlain: true }];
    const cuts = cutAtShortIds(runs, (id) => (id === "WEB-1" ? 1 : null));
    expect(cuts.get(0)).toEqual([
      { text: "a " },
      { text: "WEB-1", link: 1 },
      { text: ", WEB-2 " },
      { text: "WEB-1", link: 1 },
    ]);
    expect(cutAtShortIds(runs, () => null).size).toBe(0);
  });

  it("take no long time in a hostile text", () => {
    const start = performance.now();
    for (const part of ["A1-", "9", ".a", "WEB-1", "WEB-1.", "://", "//"]) {
      idsIn(`WEB-1${part.repeat(100_000)}`);
    }
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

describe("short ids of a page", () => {
  const text = (value: string, ...marks: string[]) => ({
    type: "text",
    text: value,
    marks: marks.map((type) => ({ type })),
  });
  const p = (...content: object[]) => ({ type: "paragraph", content });

  it("are listed once, without those in code, links and unknown blocks", () => {
    const content = [
      p(text("WEB-1 "), text("WEB-2", "code"), text(" WEB-3", "bold")),
      p(text("WEB-4", "link"), { type: "hardBreak" }, text("WEB-1")),
      { type: "codeBlock", content: [text("WEB-5")] },
      { type: "umfrage", content: [p(text("WEB-6"))] },
      {
        type: "bulletList",
        content: [{ type: "listItem", content: [p(text("WEB-7"))] }],
      },
    ];
    expect(listShortIds(content)).toEqual(
      ["WEB-1", "WEB-3", "WEB-7"].map((id) => ({ kind: "short_id", id })),
    );
  });

  it("are not more than are looked up", () => {
    const many = Array.from({ length: MAX_SHORT_IDS + 50 }, (_, index) =>
      p(text(`WEB-${index + 1} OPS-${index + 1}`)),
    );
    expect(listShortIds(many)).toHaveLength(MAX_SHORT_IDS);
  });
});
