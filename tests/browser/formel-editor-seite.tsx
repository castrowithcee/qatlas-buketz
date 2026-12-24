import type { Editor } from "@tiptap/core";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { FormulaInput } from "@/app/_ui/formula/formula-input";
import { insertField, insertFunction } from "@/app/_ui/formula/insert";
import { formulaState, storedFormula } from "@/app/_ui/formula/state";
import { FormulaSchema, type FormulaField } from "@/lib/formulas";
import { EXAMPLE_FIELDS, EXAMPLE_TABLE } from "@/lib/formulas/example";

/** The page of formel-editor.spec.ts, without the app. It is not part of it. */

type Change = Partial<Pick<FormulaField, "name" | "state">>;
type Page = {
  open(stored: string): void;
  /** Other names or states of fields, by the name they have in the example. */
  change(fields: Record<string, Change>): void;
  field(...names: string[]): void;
  call(name: string): void;
  text(): string;
  stored(): string | null;
  id(name: string): string;
};
declare global {
  interface Window {
    page: Page;
  }
}

const { tableId } = EXAMPLE_TABLE;
const idOf = (name: string) =>
  EXAMPLE_FIELDS.find((it) => it.name === name)!.id;
let editor: Editor;

function TestPage() {
  const [opened, setOpened] = useState({ stored: "", count: 0 });
  const [schema, setSchema] = useState(EXAMPLE_TABLE.schema);
  window.page = {
    open: (stored) => setOpened(({ count }) => ({ stored, count: count + 1 })),
    change: (fields) =>
      setSchema(
        new FormulaSchema(
          EXAMPLE_FIELDS.map((field) =>
            field.tableId === tableId
              ? { ...field, ...fields[field.name] }
              : field,
          ),
        ),
      ),
    field: (...names) => insertField(editor.view, names.map(idOf)),
    call: (name) => insertFunction(editor.view, name),
    text: () => formulaState(editor.state).analysis.written.text,
    stored: () => storedFormula(editor.state),
    id: idOf,
  };
  return (
    <main className="mx-auto max-w-2xl p-4">
      <h1 className="mb-2 font-semibold">Formel</h1>
      <FormulaInput
        key={opened.count}
        label="Formel"
        stored={opened.stored}
        place={{ schema, tableId }}
        onReady={(created) => {
          editor = created;
        }}
      />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TestPage />
  </StrictMode>,
);
