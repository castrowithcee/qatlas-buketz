"use client";

import { useEffect, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { Progress } from "@/app/_ui/progress";
import { Sheet } from "@/app/_ui/sheet";
import type {
  BaseUndo,
  BaseUndoKept,
  BaseUndoPreview,
  BaseUndoTarget,
} from "@/lib/bases";
import { previewUndoAction, undoAction, undoStandAction } from "./actions";
import { entries, keptText } from "./text";

const POLL_MS = 2_000;
const SHOWN_REASONS = 10;
const NO_ANSWER =
  "Der Server hat nicht geantwortet. Prüfe die Verbindung und versuche es erneut.";

/** Asks again for undos that run, as long as this is rendered. */
export function useUndos(baseId: string, given: BaseUndo[]) {
  const [asked, setAsked] = useState<Record<string, BaseUndo>>({});
  // What the page brought later is newer than what was asked for before.
  const undos = given.map((undo) =>
    undo.status === "running" ? (asked[undo.id] ?? undo) : undo,
  );
  const running = undos
    .filter(({ status }) => status === "running")
    .map(({ id }) => id)
    .join();
  useEffect(() => {
    if (!running) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    async function ask() {
      for (const id of running.split(",")) {
        const undo = await undoStandAction(baseId, id).catch(() => null);
        if (stopped) return;
        if (undo) setAsked((all) => ({ ...all, [id]: undo }));
      }
      timer = setTimeout(() => void ask(), POLL_MS);
    }
    timer = setTimeout(() => void ask(), POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [baseId, running]);
  return undos;
}

function Reasons({ reasons, kept }: { reasons: BaseUndoKept[]; kept: number }) {
  if (kept === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <p>Etwas bleibt, wie es ist. Betroffen: {entries(kept)}.</p>
      <ul className="list-disc pl-5 wrap-anywhere">
        {reasons.slice(0, SHOWN_REASONS).map((reason, at) => (
          <li key={at}>{keptText(reason)}</li>
        ))}
      </ul>
      {reasons.length > SHOWN_REASONS && <p>Und weitere.</p>}
    </div>
  );
}

function Counts({
  changed,
  trashed,
  restored,
  done,
}: Pick<BaseUndoPreview, "changed" | "trashed" | "restored"> & {
  done: boolean;
}) {
  const lines = [
    changed > 0 &&
      `Frühere Werte ${done ? "sind" : "kommen"} zurück: ${entries(changed)}.`,
    trashed > 0 &&
      `Angelegtes ${done ? "ist" : "kommt"} in den Papierkorb: ${entries(trashed)}.`,
    restored > 0 &&
      `Gelöschtes ${done ? "ist" : "kommt"} zurück: ${entries(restored)}.`,
  ].filter((line) => line !== false);
  return lines.map((line) => <p key={line}>{line}</p>);
}

/** How an undo stands or went. */
export function UndoStand({ undo }: { undo: BaseUndo }) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      {undo.status === "running" ? (
        <>
          <p role="status">
            Wird zurückgenommen.{" "}
            <Progress done={undo.done} total={undo.total} empty="" />
          </p>
          <p className="text-muted">
            Du kannst die Seite verlassen, der Stand bleibt hier sichtbar.
          </p>
        </>
      ) : undo.status === "done" ? (
        <Notice>Zurückgenommen.</Notice>
      ) : (
        <Notice tone="error">
          {undo.reason === "archived"
            ? "Abgebrochen, weil die Base archiviert ist."
            : undo.reason === "locked" || undo.reason === "restricted"
              ? "Abgebrochen, weil die Base gesperrt ist."
              : undo.reason === "forbidden"
                ? "Abgebrochen, weil die Berechtigung fehlt."
                : "Das Zurücknehmen ist fehlgeschlagen."}{" "}
          Was schon zurückgenommen ist, bleibt so.
        </Notice>
      )}
      <Counts {...undo} done />
      <Reasons reasons={undo.reasons} kept={undo.kept} />
    </div>
  );
}

/** Shows what taking back would do, does it once confirmed, and says how it went. */
export function UndoSheet({
  baseId,
  target,
  onClose,
}: {
  baseId: string;
  target: BaseUndoTarget;
  onClose: () => void;
}) {
  const [preview, setPreview] = useState<BaseUndoPreview>();
  const [undo, setUndo] = useState<BaseUndo>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const { lineId, operationId } = target;

  useEffect(() => {
    let stale = false;
    void previewUndoAction(baseId, { lineId, operationId })
      .catch(() => ({ error: NO_ANSWER }))
      .then((answer) => {
        if (stale) return;
        if ("error" in answer) setError(answer.error);
        else setPreview(answer.preview);
      });
    return () => {
      stale = true;
    };
  }, [baseId, lineId, operationId]);

  async function confirm() {
    setBusy(true);
    setError(undefined);
    const answer = await undoAction(baseId, target, preview!.state).catch(
      () => ({ error: NO_ANSWER }),
    );
    setBusy(false);
    if ("error" in answer) setError(answer.error);
    else setUndo(answer.undo);
  }

  const does = preview && preview.changed + preview.trashed + preview.restored;
  return (
    <Sheet
      title={operationId ? "Vorgang zurücknehmen" : "Zurücknehmen"}
      onClose={onClose}
      footer={
        undo ? (
          <Button onClick={onClose}>Schließen</Button>
        ) : (
          <>
            <Button onClick={onClose}>Abbrechen</Button>
            <Button
              look="danger"
              disabled={!does || busy}
              onClick={() => void confirm()}
            >
              Jetzt zurücknehmen
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-2 text-sm wrap-anywhere">
        {error && <Notice tone="error">{error}</Notice>}
        {undo ? (
          <Followed baseId={baseId} undo={undo} />
        ) : preview ? (
          <>
            {does ? (
              <p>Betroffen: {entries(preview.total)}.</p>
            ) : (
              <p>Es gibt nichts mehr zurückzunehmen.</p>
            )}
            <Counts {...preview} done={false} />
            <Reasons reasons={preview.reasons} kept={preview.kept} />
          </>
        ) : (
          !error && <p role="status">Die Vorschau wird berechnet.</p>
        )}
      </div>
    </Sheet>
  );
}

function Followed({ baseId, undo }: { baseId: string; undo: BaseUndo }) {
  const [shown] = useUndos(baseId, [undo]);
  return <UndoStand undo={shown!} />;
}

export function RunningUndos({
  baseId,
  items,
}: {
  baseId: string;
  items: BaseUndo[];
}) {
  const undos = useUndos(baseId, items);
  if (undos.length === 0) return null;
  return (
    <section
      aria-label="Größere Rücknahmen"
      className="border-control rounded-box flex flex-col gap-3 border p-3"
    >
      {undos.map((undo) => (
        <UndoStand key={undo.id} undo={undo} />
      ))}
    </section>
  );
}
