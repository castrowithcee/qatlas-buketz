import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";
import notTranslated from "../src/i18n/not-translated.json";

const root = fileURLToPath(new URL("..", import.meta.url));
const RULE = "qatlas/translated-text";

// The configuration of the project, so that this also proves that it is wired up.
const eslint = new ESLint({
  cwd: root,
  ruleFilter: ({ ruleId }) => ruleId === RULE,
});

async function found(code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).map((message) => message.messageId);
}

const converted = "src/app/_ui/area-nav.tsx";
const inJsx = (jsx: string) => `export const A = ({ on }: any) => ${jsx};`;

describe("fixed text in a converted file", () => {
  // Loading the configuration of Next takes a while.
  beforeAll(() => found("", converted), 120_000);

  it.each([
    ["German in JSX", inJsx("<p>Seite speichern</p>")],
    ["English in JSX", inJsx("<p>Save page</p>")],
    ["a string as a child", inJsx('<p>{on ? "Save" : null}</p>')],
    ["a template as a child", inJsx("<p>{`Saved at ${on}`}</p>")],
    ["a readable attribute", inJsx('<input placeholder="Search" />')],
    ["a readable property", 'export const a = [{ label: "Save" }];'],
    ["a German constant", 'export const FAILED = "Speichern fehlgeschlagen.";'],
    ["a single German word", 'export const SAVE = "Speichern";'],
  ])("fails for %s", async (_, code) => {
    expect(await found(code, converted)).toHaveLength(1);
  });

  it("fails for a German constant outside of src/app", async () => {
    const code = 'export const FAILED = "Nicht möglich";';
    expect(await found(code, "src/lib/accounts/language.ts")).toEqual([
      "german",
    ]);
  });

  it.each([
    'export const a = (x: Date) => x.toLocaleDateString("de-DE");',
    'export const a = new Intl.NumberFormat("de-DE");',
    'export const a = "a".localeCompare("b");',
  ])("fails for a fixed format: %s", async (code) => {
    expect(await found(code, converted)).toEqual(["format"]);
  });

  it.each([
    ["the name of the product", inJsx("<p>Qatlas One · Esc</p>")],
    ["symbols", inJsx('<p aria-label="">{on} / {"–"}</p>')],
    ["classes", inJsx('<p className="flex gap-2">{t("save")}</p>')],
    ["keys of messages", 'export const a = { title: "settings" };'],
    ["English of the API", 'export const a = "This page is gone.";'],
    ["imports and types", 'import "./ö"; export type A = "Gäste";'],
  ])("leaves %s", async (_, code) => {
    expect(await found(code, converted)).toEqual([]);
  });

  it("leaves what is listed as not translated", async () => {
    const entry = notTranslated.find((it) => it.endsWith("/"))!;
    const code = inJsx("<p>Seite speichern</p>");
    expect(await found(code, `${entry}added.tsx`)).toEqual([]);
    expect(await found(code, "src/app/_ui/added.tsx")).toEqual(["text"]);
  });
});
