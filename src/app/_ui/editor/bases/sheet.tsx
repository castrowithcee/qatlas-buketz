"use client";

import type { Editor } from "@tiptap/core";
import { useEffect, useState } from "react";
import type { TargetHit } from "@/lib/links/targets";
import { BASE_NAME_MAX_LENGTH } from "@/lib/bases/rules";
import { createBlockId } from "@/lib/pages/format/ids";
import { ViewChoice } from "../../bases/view-choice";
import { Button } from "../../button";
import { Field, Notice } from "../../form";
import { RESTRICTED_NOTE } from "../../link-targets";
import { Sheet } from "../../sheet";
import { Sign } from "../../symbol";
import { insertObject } from "../files/insert";
import { isEnter } from "../format-bar";
import { openTool } from "../tool-state";
import { leaveTool, useEditorValue } from "../use-editor";
import type { BaseSource } from "./live";

type Hit = TargetHit<"base">;

const SEARCH_DELAY_MS = 150;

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
    if (openTool(editor.state) !== "base") return;
    leaveTool(editor, (tr) => {
      const type = tr.doc.type.schema.nodes.base!;
      insertObject(
        tr,
        tr.selection.from,
        type.create({
          id: createBlockId(),
          base: base!.id,
          view: view ?? null,
        }),
      );
      return true;
    });
  };
  return (
    <Sheet
      title={base ? `„${base.title}“ einbetten` : "Base einbetten"}
      onClose={() => leaveTool(editor)}
      footer={null}
    >
      <div className="flex min-h-[60dvh] flex-col gap-3">
        {base ? (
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
            <ViewChoice
              pageId={source.pageId}
              baseId={base.id}
              onChoose={insert}
            />
          </>
        ) : (
          <Search find={source.find} onPick={setBase} />
        )}
      </div>
    </Sheet>
  );
}

function Search({
  find,
  onPick,
}: {
  find: BaseSource["find"];
  onPick: (base: Hit) => void;
}) {
  const [text, setText] = useState("");
  /** Null: the search failed. */
  const [found, setFound] = useState<{ text: string; hits: Hit[] | null }>();
  const wanted = text.trim();
  useEffect(() => {
    // An answer to an earlier text is dropped.
    let isStale = false;
    const answer = (hits: Hit[] | null) => {
      if (!isStale) setFound({ text: wanted, hits });
    };
    const timer = setTimeout(
      () => void find(wanted).then(answer, () => answer(null)),
      wanted ? SEARCH_DELAY_MS : 0,
    );
    return () => {
      isStale = true;
      clearTimeout(timer);
    };
  }, [wanted, find]);
  const hits = found?.hits ?? [];
  const isAnswered = found?.text === wanted;
  return (
    <>
      <div
        role="search"
        onKeyDown={(event) => {
          const [first] = hits;
          if (!isEnter(event) || !wanted || !isAnswered || !first) return;
          // The next step takes the focus, and must not take this key.
          event.preventDefault();
          onPick(first);
        }}
      >
        <Field
          label="Base suchen"
          data-autofocus
          autoFocus
          type="search"
          autoComplete="off"
          enterKeyHint="go"
          maxLength={BASE_NAME_MAX_LENGTH}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      <p
        role="status"
        className={
          isAnswered && hits.length > 0 ? "sr-only" : "text-muted text-sm"
        }
      >
        {!isAnswered
          ? "Bases werden geladen."
          : !found.hits
            ? "Die Bases konnten nicht geladen werden."
            : hits.length === 0
              ? wanted
                ? "Keine Base gefunden."
                : "Noch keine Bases."
              : hits.length === 1
                ? "1 Base"
                : `${hits.length} Bases`}
      </p>
      {hits.length > 0 && (
        <ul aria-label="Bases" className="flex flex-col">
          {hits.map((hit) => (
            <li key={hit.id}>
              <Button
                look="quiet"
                className="text-fg w-full !justify-start text-start wrap-anywhere"
                onClick={() => onPick(hit)}
              >
                <Sign kind="base" id={hit.id} symbol={hit.symbol} />
                <span className="min-w-0">
                  {hit.title}
                  {hit.restricted && (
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
    </>
  );
}
