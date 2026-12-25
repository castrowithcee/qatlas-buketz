"use client";

import type { Editor } from "@tiptap/core";
import { useEffect, useRef, useState } from "react";
import type { TargetHit } from "@/lib/links/targets";
import { BOARD_NAME_MAX_LENGTH } from "@/lib/boards/rules";
import { createBlockId } from "@/lib/pages/format/ids";
import { Button } from "../../button";
import { Field, Notice } from "../../form";
import { RESTRICTED_NOTE } from "../../link-targets";
import { Sheet } from "../../sheet";
import { Sign } from "../../symbol";
import { insertObject } from "../files/insert";
import { isEnter } from "../format-bar";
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

const FAILED = "Die Boards konnten nicht geladen werden.";
const SEARCH_DELAY_MS = 150;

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
  const [text, setText] = useState("");
  /** Null: the search failed. */
  const [found, setFound] = useState<{
    text: string;
    hits: TargetHit[] | null;
  }>();
  const [error, setError] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const wanted = text.trim();
  const latest = useRef(source);
  useEffect(() => {
    latest.current = source;
  });
  useEffect(() => {
    // An answer to an earlier text is dropped.
    let isStale = false;
    const answer = (hits: TargetHit[] | null) => {
      if (!isStale) setFound({ text: wanted, hits });
    };
    const timer = setTimeout(
      () => {
        latest.current.find(wanted).then(answer, () => answer(null));
      },
      wanted ? SEARCH_DELAY_MS : 0,
    );
    return () => {
      isStale = true;
      clearTimeout(timer);
    };
  }, [wanted]);

  const hits = found?.hits ?? [];
  const isAnswered = found?.text === wanted;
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

  async function create() {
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
      <div className="flex min-h-[60dvh] flex-col gap-3">
        <div
          role="search"
          onKeyDown={(event) => {
            const [first] = hits;
            if (isEnter(event) && wanted && isAnswered && first) {
              insert(first.id);
            }
          }}
        >
          <Field
            label="Board suchen"
            data-autofocus
            type="search"
            autoComplete="off"
            enterKeyHint="go"
            maxLength={BOARD_NAME_MAX_LENGTH}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        <Button
          icon="plus"
          className="self-start wrap-anywhere"
          disabled={isBusy}
          onClick={() => void create()}
        >
          {wanted
            ? `Neues Board „${wanted}“ anlegen`
            : "Neues Board hier anlegen"}
        </Button>
        {error && <Notice tone="error">{error}</Notice>}
        <p
          role="status"
          className={
            isAnswered && hits.length > 0 ? "sr-only" : "text-muted text-sm"
          }
        >
          {!isAnswered
            ? "Boards werden geladen."
            : !found.hits
              ? FAILED
              : hits.length === 0
                ? wanted
                  ? "Kein Board gefunden."
                  : "Noch keine Boards."
                : hits.length === 1
                  ? "1 Board"
                  : `${hits.length} Boards`}
        </p>
        {hits.length > 0 && (
          <ul aria-label="Boards" className="flex flex-col">
            {hits.map(({ id, title, symbol, place, restricted }) => (
              <li key={id}>
                <Button
                  look="quiet"
                  className="text-fg w-full !justify-start text-start wrap-anywhere"
                  onClick={() => insert(id)}
                >
                  <Sign kind="board" id={id} symbol={symbol} />
                  <span className="min-w-0">
                    {title}
                    <span className="text-muted block text-[0.8125rem]">
                      {place}
                    </span>
                    {restricted && (
                      <span className="text-notice block text-[0.8125rem]">
                        {RESTRICTED_NOTE}
                      </span>
                    )}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Sheet>
  );
}
