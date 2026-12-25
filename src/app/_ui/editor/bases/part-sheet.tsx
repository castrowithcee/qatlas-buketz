"use client";

import type { Editor } from "@tiptap/core";
import { useState } from "react";
import { BASE_NAME_MAX_LENGTH } from "@/lib/bases/rules";
import type { TargetHit } from "@/lib/links/targets";
import { ButtonSheet } from "../../bases/button-sheet";
import { PageFormSheet } from "../../bases/page-form-sheet";
import { Button } from "../../button";
import { Notice } from "../../form";
import { RESTRICTED_NOTE } from "../../link-targets";
import { Sheet } from "../../sheet";
import { TargetSearch } from "../../target-search";
import { openTool } from "../tool-state";
import { leaveTool, useEditorValue } from "../use-editor";
import { insertOfBase } from "./insert";
import type { BaseSource } from "./live";

type Part = "form" | "button";

/** Sets up a form or a button of a base for where the cursor stands. First its base is chosen. */
export function PartSheet({
  editor,
  source,
}: {
  editor: Editor;
  source: BaseSource;
}) {
  const tool = useEditorValue(editor, openTool);
  return (
    (tool === "form" || tool === "button") && (
      <Choice key={tool} editor={editor} source={source} part={tool} />
    )
  );
}

function Choice({
  editor,
  source,
  part,
}: {
  editor: Editor;
  source: BaseSource;
  part: Part;
}) {
  const [base, setBase] = useState<TargetHit<"base"> | null>(null);
  const close = () => leaveTool(editor);
  if (!base) {
    return (
      <Sheet
        title={part === "form" ? "Formular einfügen" : "Knopf einfügen"}
        onClose={close}
        footer={null}
      >
        <TargetSearch
          one="Base"
          many="Bases"
          none={{ found: "Keine Base gefunden.", yet: "Noch keine Bases." }}
          maxLength={BASE_NAME_MAX_LENGTH}
          find={source.find}
          onChoose={setBase}
        />
      </Sheet>
    );
  }
  const insert = (attrs: Record<string, string>) => {
    // It was closed while the form was made.
    if (openTool(editor.state) === part) {
      insertOfBase(editor, part, { base: base.id, ...attrs });
    }
  };
  const of = { id: base.id, name: base.title };
  const above = (
    <>
      <Button
        icon="back"
        look="quiet"
        className="self-start"
        onClick={() => setBase(null)}
      >
        Andere Base
      </Button>
      {base.restricted && <Notice>{RESTRICTED_NOTE}</Notice>}
    </>
  );
  return part === "form" ? (
    <PageFormSheet
      pageId={source.pageId}
      base={of}
      onClose={close}
      onDone={(form) => insert({ form })}
    >
      {above}
    </PageFormSheet>
  ) : (
    <ButtonSheet
      base={of}
      onClose={close}
      onDone={({ fieldId, entryId, label }) =>
        insert({ field: fieldId, entry: entryId, label })
      }
    >
      {above}
    </ButtonSheet>
  );
}
