"use client";

import type { Editor } from "@tiptap/core";
import { useState } from "react";
import type { TargetHit } from "@/lib/links/targets";
import { BOARD_NAME_MAX_LENGTH } from "@/lib/boards/rules";
import { createBlockId } from "@/lib/pages/format/ids";
import { Button } from "../../button";
import { Notice } from "../../form";
import { Sheet } from "../../sheet";
import { TargetSearch } from "../../target-search";
import { insertObject } from "../files/insert";
import { openTool } from "../tool-state";
import { leaveTool, useEditorValue } from "../use-editor";

export type BoardSource = {
  /** Those that the author sees, without a text what changed last. Null when the page is not seen any more. */
  find: (text: string) => Promise<TargetHit[] | null>;
  /** A new one in the place of the page. */
  create: (
    name?: string,
  ) => Promise<
    { status: "created"; id: string } | { status: "refused"; message: string }
  >;
};

/** Chooses a board or makes a new one for where the cursor stands. */
export function BoardSheet({
  editor,
  source,
}: {
  editor: Editor;
  source: BoardSource;
}) {
  const tool = useEditorValue(editor, openTool);
  return tool === "board" && <Choice editor={editor} source={source} />;
}

function Choice({ editor, source }: { editor: Editor; source: BoardSource }) {
  const [error, setError] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const insert = (id: string) =>
    leaveTool(editor, (tr) => {
      const type = tr.doc.type.schema.nodes.board!;
      insertObject(
        tr,
        tr.selection.from,
        type.create({ id: createBlockId(), board: id }),
      );
      return true;
    });

  async function create(wanted: string) {
    if (isBusy) return;
    setIsBusy(true);
    setError(undefined);
    const answer = await source.create(wanted || undefined).catch(() => ({
      status: "refused" as const,
      message: "Keine Antwort. Prüfe die Verbindung und versuche es erneut.",
    }));
    setIsBusy(false);
    if (answer.status === "refused") setError(answer.message);
    else if (openTool(editor.state) === "board") insert(answer.id);
  }

  return (
    <Sheet
      title="Board einbetten"
      onClose={() => leaveTool(editor)}
      footer={null}
    >
      <TargetSearch
        one="Board"
        many="Boards"
        none={{ found: "Kein Board gefunden.", yet: "Noch keine Boards." }}
        maxLength={BOARD_NAME_MAX_LENGTH}
        find={source.find}
        onChoose={({ id }) => insert(id)}
      >
        {(wanted) => (
          <>
            <Button
              icon="plus"
              className="self-start wrap-anywhere"
              disabled={isBusy}
              onClick={() => void create(wanted)}
            >
              {wanted
                ? `Neues Board „${wanted}“ anlegen`
                : "Neues Board hier anlegen"}
            </Button>
            {error && <Notice tone="error">{error}</Notice>}
          </>
        )}
      </TargetSearch>
    </Sheet>
  );
}
