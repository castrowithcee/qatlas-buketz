import type { Editor } from "@tiptap/core";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { Field } from "@/app/_ui/form";
import {
  FormulaEditor,
  type FormulaChange,
  type FormulaRefusal,
} from "@/app/_ui/formula/formula-editor";
import { FormulaInput } from "@/app/_ui/formula/formula-input";
import { insertField, insertFunction } from "@/app/_ui/formula/insert";
import { formulaState, storedFormula } from "@/app/_ui/formula/state";
import { Sheet } from "@/app/_ui/sheet";
import { FormulaSchema, type FormulaField } from "@/lib/formulas";
import {
  EXAMPLE_CONTEXT,
  EXAMPLE_FIELDS,
  EXAMPLE_TABLE,
} from "@/lib/formulas/example";

/** The page of formel-editor.spec.ts, without the app. It is not part of it. */

type Change = Partial<Pick<FormulaField, "name" | "state">>;
type Page = {
  open(stored: string): void;
  /** Opens the whole editor in a sheet. */
  edit(stored?: string): void;
  /** How the next formula is refused. */
  refusal: FormulaRefusal | null;
  applied: FormulaChange | null;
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
const ENTRIES = [
  { id: "article", name: "Schraube M8" },
  { id: "other", name: "Mutter M8" },
];
let editor: Editor;

function EditorSheet({
  stored,
  schema,
  onClose,
}: {
  stored: string;
  schema: FormulaSchema;
  onClose: () => void;
}) {
  const [name, setName] = useState("Etikettentext");
  const [hasChanges, setChanges] = useState(false);
  const [isAsking, setAsking] = useState(false);
  const isUnsaved = hasChanges || name !== "Etikettentext";
  return (
    <>
      <Sheet
        title="Formel bearbeiten"
        wide="extra"
        footer={null}
        onClose={() => (isUnsaved ? setAsking(true) : onClose())}
      >
        <Field
          label="Name"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <FormulaEditor
          stored={stored || null}
          place={{ schema, tableId }}
          fieldId={idOf("Notiz")}
          format={null}
          entries={ENTRIES}
          read={async (entryId) => ({ ...EXAMPLE_CONTEXT, entryId })}
          onApply={async (change) => {
            const { refusal } = window.page;
            window.page.refusal = null;
            if (refusal) return refusal;
            window.page.applied = change;
            onClose();
          }}
          onCancel={onClose}
          onUnsavedChange={setChanges}
        />
      </Sheet>
      {isAsking && (
        <ConfirmSheet
          title="Änderungen verwerfen?"
          confirm="Verwerfen"
          onClose={() => setAsking(false)}
          onConfirm={onClose}
        >
          Deine Änderungen an der Formel sind noch nicht übernommen.
        </ConfirmSheet>
      )}
    </>
  );
}

function TestPage() {
  const [opened, setOpened] = useState({ stored: "", count: 0 });
  const [sheet, setSheet] = useState<string | null>(null);
  const [schema, setSchema] = useState(EXAMPLE_TABLE.schema);
  window.page = {
    refusal: window.page?.refusal ?? null,
    applied: window.page?.applied ?? null,
    open: (stored) => setOpened(({ count }) => ({ stored, count: count + 1 })),
    edit: (stored = "") => setSheet(stored),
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
  if (sheet !== null) {
    return (
      <EditorSheet
        stored={sheet}
        schema={schema}
        onClose={() => setSheet(null)}
      />
    );
  }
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
