"use client";

import { useEffect, useEffectEvent, useState } from "react";
import {
  deleteBaseAction,
  previewBaseDeletionAction,
  restoreBaseAction,
  type BaseDeleted,
} from "./base-trash-actions";
import { deletionLines, type BaseTarget } from "./base-trash-text";
import { CONTENT_ID } from "./content-id";
import { FormSheet } from "./form-sheet";
import { offerUndo } from "./undo";

const NO_ANSWER = {
  status: "refused",
  message:
    "Der Server hat nicht geantwortet. Prüfe die Verbindung und versuche es erneut.",
} as const;

type Preview = Extract<
  Awaited<ReturnType<typeof previewBaseDeletionAction>>,
  { status: "ok" }
>;

/**
 * Says what a deletion in a base changes, deletes on "Löschen" and offers to take it back. Render it
 * where it stays when what is deleted goes. A single entry without links and comments goes without asking.
 */
export function DeleteBaseSheet({
  target,
  name,
  leaves = false,
  onClose,
  onDeleted,
}: {
  target: BaseTarget;
  /** What the message calls it; for several entries their number is said. */
  name: string;
  /** The page of what goes is open. */
  leaves?: boolean;
  onClose: () => void;
  onDeleted?: (answer: BaseDeleted) => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string>();
  // As it was when the sheet opened, so that a change of others is noticed.
  const [version, setVersion] = useState(
    "version" in target ? target.version : 0,
  );
  const isSingle = target.kind === "entries" && target.entries.length === 1;
  const sent: BaseTarget =
    target.kind === "entries" ? target : { ...target, version };

  async function send() {
    setError(undefined);
    const answer = await deleteBaseAction(sent, leaves).catch(() => NO_ANSWER);
    if (answer.status === "refused") {
      setError(answer.message);
      if ("version" in answer && answer.version !== undefined) {
        setVersion(answer.version);
        await load();
      }
      return;
    }
    onClose();
    onDeleted?.(answer);
    const { back, kept } = answer;
    const gone = back.kind === "entries" ? back.entries.length : 1;
    const what =
      back.kind !== "entries"
        ? `${back.kind === "table" ? "Tabelle" : "Feld"} „${name}“ gelöscht.`
        : isSingle
          ? `„${name}“ gelöscht.`
          : `${gone.toLocaleString("de-DE")} Einträge gelöscht.`;
    offerUndo({
      text:
        kept > 0
          ? `${what} ${kept.toLocaleString("de-DE")} nicht, weil sie inzwischen geändert wurden.`
          : what,
      async undo() {
        const restored = await restoreBaseAction(back);
        return restored.status === "restored"
          ? {
              ok: true,
              message: ["Wiederhergestellt.", ...restored.notes].join(" "),
            }
          : { ok: false, message: restored.message };
      },
    });
    // What opened the sheet may go with what was deleted.
    setTimeout(() => {
      if (document.activeElement !== document.body) return;
      document.getElementById(CONTENT_ID)?.focus({ preventScroll: true });
    });
  }

  async function load() {
    const answer = await previewBaseDeletionAction(sent).catch(() => NO_ANSWER);
    if (answer.status === "ok") setPreview(answer);
    else setError(answer.message);
    return answer;
  }

  const [isQuiet, setQuiet] = useState(isSingle);
  const ask = useEffectEvent(() =>
    previewBaseDeletionAction(sent).catch(() => NO_ANSWER),
  );
  const sendQuietly = useEffectEvent(send);
  useEffect(() => {
    let isOpen = true;
    void ask().then(async (answer) => {
      if (!isOpen) return;
      if (answer.status !== "ok") {
        setQuiet(false);
        return setError(answer.message);
      }
      setPreview(answer);
      const { linkCount, commentCount } = answer.preview;
      if (isSingle && linkCount + commentCount === 0) await sendQuietly();
      setQuiet(false);
    });
    return () => {
      isOpen = false;
    };
  }, [isSingle]);

  if (isQuiet) return null;
  return (
    <FormSheet
      title={
        target.kind === "entries"
          ? isSingle
            ? `„${name}“ löschen?`
            : `${target.entries.length.toLocaleString("de-DE")} Einträge löschen?`
          : `${target.kind === "table" ? "Tabelle" : "Feld"} „${name}“ löschen?`
      }
      submit={preview && "Löschen"}
      look="danger"
      error={error}
      onClose={onClose}
      onSend={send}
    >
      <div aria-live="polite" className="flex flex-col gap-2 wrap-anywhere">
        {!preview && !error && <p>Wird geladen…</p>}
        {preview &&
          deletionLines(
            preview.preview,
            target,
            preview.until,
            preview.isLeast,
          ).map((line) => <p key={line}>{line}</p>)}
      </div>
    </FormSheet>
  );
}
