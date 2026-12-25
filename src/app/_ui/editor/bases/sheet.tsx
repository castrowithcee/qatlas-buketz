"use client";

import type { Editor } from "@tiptap/core";
import { useState } from "react";
import type { TargetHit } from "@/lib/links/targets";
import { BASE_NAME_MAX_LENGTH } from "@/lib/bases/rules";
import { ViewChoice } from "../../bases/view-choice";
import { Button } from "../../button";
import { Notice } from "../../form";
import { RESTRICTED_NOTE } from "../../link-targets";
import { Sheet } from "../../sheet";
import { TargetSearch } from "../../target-search";
import { openTool } from "../tool-state";
import { leaveTool, useEditorValue } from "../use-editor";
import { insertBase } from "./insert";
import type { BaseSource } from "./live";

type Hit = TargetHit<"base">;

/** Chooses a base for where the cursor stands, and then what of it is shown there. */
export function BaseSheet({
  editor,
  source,
}: {
  editor: Editor;
  source: BaseSource;
}) {
  const tool = useEditorValue(editor, openTool);
  return tool === "base" && <Choice editor={editor} source={source} />;
}

function Choice({ editor, source }: { editor: Editor; source: BaseSource }) {
  const [base, setBase] = useState<Hit | null>(null);
  const insert = (view?: string) => {
    // It was closed while a view was made.
    if (openTool(editor.state) === "base") insertBase(editor, base!.id, view);
  };
  return (
    <Sheet
      title={base ? `„${base.title}“ einbetten` : "Base einbetten"}
      onClose={() => leaveTool(editor)}
      footer={null}
    >
      {base ? (
        <div className="flex min-h-[60dvh] flex-col gap-3">
          <Button
            icon="back"
            look="quiet"
            className="self-start"
            onClick={() => setBase(null)}
          >
            Andere Base
          </Button>
          {base.restricted && <Notice>{RESTRICTED_NOTE}</Notice>}
          <ViewChoice
            pageId={source.pageId}
            baseId={base.id}
            onChoose={insert}
          />
        </div>
      ) : (
        <TargetSearch
          one="Base"
          many="Bases"
          none={{ found: "Keine Base gefunden.", yet: "Noch keine Bases." }}
          maxLength={BASE_NAME_MAX_LENGTH}
          find={source.find}
          onChoose={setBase}
        />
      )}
    </Sheet>
  );
}
