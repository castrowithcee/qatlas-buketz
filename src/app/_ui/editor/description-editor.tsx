"use client";

import type { ComponentProps } from "react";
import { MAX_BLOCKS } from "@/lib/pages/format/limits";
import { DESCRIPTION_MAX_LENGTH } from "@/lib/tasks/rules";
import { loadTaskTitlesAction } from "./actions";
import { previewsFrom } from "./links/source";
import { LiveEditor, type LiveWords } from "./live-editor";
import { mentionsFrom } from "./mention-search";
import { findFrom } from "./reference-search";
import { textLimit } from "./text-limit";

const limit = textLimit(DESCRIPTION_MAX_LENGTH);

const WORDS: LiveWords = {
  field: "Beschreibung",
  hint: "Tippe, um eine Beschreibung zu ergänzen.",
  toolbar: "Beschreibung bearbeiten",
  people: "Auch in dieser Beschreibung",
  agent: "Ein Agent hat diese Beschreibung geändert.",
  refused: {
    text_too_long: `Eine Beschreibung hat höchstens ${DESCRIPTION_MAX_LENGTH.toLocaleString("de-DE")} Zeichen. Lege für mehr eine Seite an.`,
    too_many_blocks: `Eine Beschreibung hat höchstens ${MAX_BLOCKS.toLocaleString("de-DE")} Bausteine. Lege für mehr eine Seite an.`,
  },
  end: {
    read_only: "Die Beschreibung lässt sich gerade nicht ändern.",
    gone: "Die Beschreibung lässt sich gerade nicht öffnen.",
    signed_out: "Du bist abgemeldet und kannst hier gerade nicht schreiben.",
    full: "Gerade haben zu viele Personen etwas zum Schreiben offen. Du kannst die Beschreibung lesen.",
    outdated:
      "Qatlas One wurde aktualisiert. Lade die Seite neu, um weiterzuschreiben.",
    newer_page:
      "Diese Beschreibung wurde mit einer neueren Version von Qatlas One geschrieben. Du kannst sie nur lesen.",
  },
  offline: "Du kannst die Beschreibung lesen, aber gerade nicht schreiben.",
  cannotShow:
    "Diese Beschreibung enthält Bausteine, die sich hier nicht bearbeiten lassen. Du kannst sie lesen oder als Markdown ändern.",
  manyBlocks: "Diese Beschreibung hat",
};

/** The description of a task to write in, not as tall as a page. */
export function TaskDescription(
  props: Pick<
    ComponentProps<typeof LiveEditor>,
    "accountId" | "placeId" | "isPaused" | "head" | "action" | "onDisplay"
  > & { taskId: string },
) {
  return (
    <div className="quiet-text [&_.ProseMirror]:min-h-24">
      <LiveEditor
        {...props}
        schema="text"
        words={WORDS}
        limit={limit}
        loadTitles={(targets) => loadTaskTitlesAction(props.taskId, targets)}
        findTargets={findFrom("task", props.taskId)}
        previews={previewsFrom("task", props.taskId)}
        mentions={mentionsFrom("task", props.taskId)}
      />
    </div>
  );
}
