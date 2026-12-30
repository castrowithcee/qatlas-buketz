import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const SOURCE = path.resolve(__dirname, "../..");

const CONSTRAINTS = ["required", "pattern", "min", "max", "minLength"];

/** Files with a raw field that the rule below cannot see to be taken care of. */
const OPEN = [
  "app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/dependency-list.tsx",
  "app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/subtask-list.tsx",
  "app/_ui/chat/channel-settings.tsx",
  "app/_ui/chat/new-channel.tsx",
  // Its form is there only without a script.
  "app/_ui/place-access-list.tsx",
  // The fieldset around the group takes it over.
  "app/_ui/page-sheets.tsx",
];

/** Raw fields that the browser checks and whose refusal nothing takes over, as "file:line". */
function left(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(path.join(SOURCE, file), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found: string[] = [];
  function visit(node: ts.Node, isUnchecked: boolean) {
    if (
      ts.isJsxElement(node) &&
      node.openingElement.tagName.getText() === "form"
    ) {
      isUnchecked ||= node.openingElement.attributes.properties.some(
        (one) => one.name?.getText() === "noValidate",
      );
    }
    if (
      !isUnchecked &&
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ["input", "textarea", "select"].includes(node.tagName.getText())
    ) {
      const attributes = node.attributes.properties;
      // The browser checks no field that cannot be written to.
      const isReadOnly = attributes.some(
        (one) => one.name?.getText() === "readOnly",
      );
      const isChecked = attributes.some((one) => {
        const name = one.name?.getText();
        if (name !== "type") return CONSTRAINTS.includes(name ?? "");
        return /^"(email|url|number)"$/.test(
          (one as ts.JsxAttribute).initializer?.getText() ?? "",
        );
      });
      const isTaken = attributes.some((one) =>
        /\bonInvalid\b|\.control\}$/.test(one.getText()),
      );
      if (isChecked && !isReadOnly && !isTaken) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        found.push(`${file}:${line + 1}`);
      }
    }
    ts.forEachChild(node, (child) => visit(child, isUnchecked));
  }
  visit(source, false);
  return found;
}

it("leaves no raw field with a rule to the bubble of the browser", () => {
  const files = readdirSync(SOURCE, { recursive: true, encoding: "utf8" })
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"));
  expect(files.filter((file) => !OPEN.includes(file)).flatMap(left)).toEqual(
    [],
  );
});
