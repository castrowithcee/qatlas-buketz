"use client";

import type { Editor } from "@tiptap/core";
import { createBlockId } from "@/lib/pages/format/ids";
import { Sheet } from "../../sheet";
import { FilePicker } from "../../uploads/file-picker";
import { openTool } from "../tool-state";
import { leaveTool, useEditorValue } from "../use-editor";
import { insertFile } from "./insert";
import { addFiles, filesConfig } from "./plugin";

/** Chooses a file of the place or new ones for where the cursor stands. */
export function FilesSheet({ editor }: { editor: Editor }) {
  const tool = useEditorValue(editor, openTool);
  const config = filesConfig(editor.state);
  if (tool !== "files" || !config) return null;
  return (
    <Sheet
      title="Datei anfügen"
      onClose={() => leaveTool(editor)}
      footer={null}
    >
      <div className="flex min-h-[60dvh] flex-col">
        <FilePicker
          accountId={config.accountId}
          place={config.place}
          maxBytes={config.maxBytes}
          onPick={(file) =>
            leaveTool(editor, (tr) =>
              insertFile(tr, tr.selection.from, file, createBlockId()),
            )
          }
          onFiles={(files) => {
            leaveTool(editor);
            addFiles(editor.view, files, editor.state.selection.from);
          }}
        />
      </div>
    </Sheet>
  );
}
