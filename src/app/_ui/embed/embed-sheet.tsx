"use client";

import { useRef, useState } from "react";
import type { ShownObject } from "@/lib/pages/embeddable";
import { PAGE_TITLE_MAX_LENGTH } from "@/lib/pages/rules";
import { Notice } from "../form";
import { Sheet } from "../sheet";
import { TargetSearch } from "../target-search";
import { findPagesAction } from "./actions";
import { embed } from "./embed";

/** Chooses the page that shows a board, a base or a file, among those that the account may edit. */
export function EmbedSheet({
  workspaceId,
  object,
  onClose,
}: {
  workspaceId: string;
  object: ShownObject & { name: string };
  onClose: () => void;
}) {
  const [error, setError] = useState<string>();
  const busy = useRef(false);

  async function choose(pageId: string) {
    if (busy.current) return;
    busy.current = true;
    setError(undefined);
    const refusal = await embed(pageId, object);
    busy.current = false;
    if (refusal === undefined) onClose();
    else setError(refusal);
  }

  return (
    <Sheet
      title={`„${object.name}“ in Seite einbetten`}
      onClose={onClose}
      footer={null}
    >
      <TargetSearch
        one="Seite"
        many="Seiten"
        none={{
          found: "Keine Seite gefunden, die du bearbeiten darfst.",
          yet: "Es gibt keine Seite, die du bearbeiten darfst.",
        }}
        maxLength={PAGE_TITLE_MAX_LENGTH}
        find={(text) => findPagesAction(workspaceId, text)}
        onChoose={({ id }) => void choose(id)}
      >
        {() => error && <Notice tone="error">{error}</Notice>}
      </TargetSearch>
    </Sheet>
  );
}
