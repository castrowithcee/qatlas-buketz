import { expect, it } from "vitest";
import { taskFromText } from "./task-text";

const ID = "11111111-1111-4111-8111-111111111111";
const titleOf = (body: string) => taskFromText(body, "/chat").title;
const textOf = (body: string) =>
  taskFromText(body, "/chat").description.replace(
    /^\[Nachricht im Chat\]\(\/chat\)\n\n/,
    "",
  );

it("takes the first line without its markup as the title", () => {
  expect(titleOf("\n\n**Bitte** die `Liste`  prüfen\nund mehr")).toBe(
    "Bitte die Liste prüfen",
  );
  expect(titleOf("# Oh\n\nText")).toBe("Oh");
  expect(titleOf("- eins\n- zwei")).toBe("eins");
  expect(titleOf("Um 10:30 [hier](https://example.org), :u[jetzt]")).toBe(
    "Um 10:30 hier, jetzt",
  );
  expect(titleOf("```\ncode\n```")).toBe("code");
  expect(titleOf("![](https://example.org/a.png)")).toBe(
    "Aufgabe aus dem Chat",
  );
});

it("goes by the name of a file without a word", () => {
  expect(taskFromText("", "/chat", "Angebot.pdf")).toEqual({
    title: "Angebot.pdf",
    description: "[Nachricht im Chat](/chat)",
  });
  expect(taskFromText("", "/chat").title).toBe("Aufgabe aus dem Chat");
  expect(taskFromText("Prüfen", "/chat", "Angebot.pdf").title).toBe("Prüfen");
});

it("cuts a long line between words", () => {
  const title = titleOf("Wörter ".repeat(40));
  expect(title).toMatch(/^(Wörter )+Wörter…$/);
  expect(title.length).toBeLessThanOrEqual(121);
  expect(titleOf("😀".repeat(200))).toBe(`${"😀".repeat(120)}…`);
});

it("keeps the text, with names instead of mentions", () => {
  const body = `Hallo [@Anna \\*B\\*](qatlas-one:account/${ID}),\r\n:mention[Ben]{account="${ID}"} *bitte*`;
  expect(textOf(body)).toBe("Hallo @Anna \\*B\\*,\n@Ben *bitte*");
  expect(titleOf(body)).toBe("Hallo @Anna *B*,");
  expect(textOf(`Frag [@Bote](qatlas-one:agent/${ID})`)).toBe("Frag @Bote");
  // As text it was not a mention before either.
  const code = `\`[@Anna](qatlas-one:account/${ID})\``;
  expect(textOf(code)).toBe(code);
});
