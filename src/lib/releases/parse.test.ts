import { describe, expect, it } from "vitest";
import { isNewer, MAX_NOTES_LENGTH, parseRelease } from "./parse";

// As .github/workflows/release.yml puts it together.
const body = (de: string, en = "- English") =>
  `${en}\n\n## Neuerungen (Deutsch)\n\n${de}\n`;
const notesOf = (text: string) => parseRelease("v1.4.0", text)?.notes;

describe("comparing versions", () => {
  it.each([
    ["1.4.0", "1.3.9", true],
    ["1.10.0", "1.9.0", true],
    ["2.0.0", "1.99.99", true],
    ["1.4.0", "1.4.0", false],
    ["1.3.0", "1.4.0", false],
    ["1.4.0", "1.4.0-rc.1", true],
    ["1.4.0", "1.5.0-rc.1", false],
    ["1.5.0-rc.1", "1.4.0", false],
    ["1.4.0", "dev", false],
    ["1.4.0", "", false],
    ["dev", "1.4.0", false],
    ["1.4", "1.3.0", false],
    ["01.4.0", "1.3.0", false],
    ["9999999999.0.0", "1.0.0", false],
  ])("%s newer than %s: %s", (candidate, running, expected) => {
    expect(isNewer(candidate, running)).toBe(expected);
  });
});

describe("reading a release", () => {
  it("takes the version and the German lines alone", () => {
    expect(parseRelease("v1.4.0", body("- Eins\n- Zwei"))).toEqual({
      version: "1.4.0",
      notes: "Eins\nZwei",
    });
    expect(notesOf(body("- Eins\r\nProse\r\n## Anderes\r\n- Drei"))).toBe(
      "Eins",
    );
  });

  it.each(["latest", "v1.4", "v1.4.0-rc.1", "<b>", ""])(
    "refuses the tag %j",
    (tag) => expect(parseRelease(tag, body("- x"))).toBeNull(),
  );

  it("has no notes without the section or in another format", () => {
    expect(notesOf("- English only")).toBe("");
    expect(notesOf("### Neuerungen (Deutsch)\n- x")).toBe("");
    expect(notesOf(body("<ul><li>x</li></ul>\n* y\n-z"))).toBe("");
  });

  it("keeps HTML as text and drops control characters", () => {
    expect(notesOf(body("- <script>a</script>\u0000b\ud800"))).toBe(
      "<script>a</script> b\ufffd",
    );
  });

  it("stops at the longest allowed length", () => {
    const line = `- ${"x".repeat(98)}`;
    const notes = notesOf(body(Array(100).fill(line).join("\n")))!.split("\n");
    expect(notes).toHaveLength(19);
    expect(
      notes.map((note) => `- ${note}`).join("\n").length,
    ).toBeLessThanOrEqual(MAX_NOTES_LENGTH);
    expect(notesOf(body(`- ${"x".repeat(MAX_NOTES_LENGTH)}`))).toBe("");
  });
});
