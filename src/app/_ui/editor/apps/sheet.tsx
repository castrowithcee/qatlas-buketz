"use client";

import type { Editor } from "@tiptap/core";
import type { AppHit } from "@/lib/apps/on-page";
import { BASE_NAME_MAX_LENGTH } from "@/lib/bases/rules";
import { createBlockId } from "@/lib/pages/format/ids";
import type { LiveApp } from "../../apps/embed/live-apps";
import { Sheet } from "../../sheet";
import { TargetSearch } from "../../target-search";
import type { LiveBlocks } from "../bases/live";
import { insertObject } from "../files/insert";
import { openTool } from "../tool-state";
import { leaveTool, useEditorValue } from "../use-editor";

/** What an editor needs to show apps and to offer them. Stays the same one. */
export type AppSource = {
  blocks: LiveBlocks<LiveApp>;
  /** Those that the author may open, by name. Null when the page is not seen any more. */
  find: (text: string) => Promise<AppHit[] | null>;
};

/** Chooses an app for where the cursor stands. Which of its pages comes first is chosen at the block. */
export function AppSheet({
  editor,
  source,
}: {
  editor: Editor;
  source: AppSource;
}) {
  const isOpen = useEditorValue(editor, openTool) === "app";
  const insert = ({ id }: AppHit) =>
    leaveTool(editor, (tr) => {
      const type = tr.doc.type.schema.nodes.app!;
      insertObject(
        tr,
        tr.selection.from,
        type.create({ id: createBlockId(), app: id }),
      );
      return true;
    });
  return (
    isOpen && (
      <Sheet
        title="App einbetten"
        onClose={() => leaveTool(editor)}
        footer={null}
      >
        <TargetSearch
          one="App"
          many="Apps"
          none={{
            found: "Keine App gefunden.",
            yet: "Noch keine Apps, die du öffnen darfst.",
          }}
          maxLength={BASE_NAME_MAX_LENGTH}
          find={source.find}
          onChoose={insert}
        >
          {() => (
            <p className="text-muted text-sm">
              Wer die Seite liest, braucht zusätzlich Zugang zur App.
            </p>
          )}
        </TargetSearch>
      </Sheet>
    )
  );
}
