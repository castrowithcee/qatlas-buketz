"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type DragEvent, type FormEvent } from "react";
import { Button } from "@/app/_ui/button";
import { controlClass } from "@/app/_ui/choice";
import { Field, Notice } from "@/app/_ui/form";
import { pageImportPath } from "@/lib/auth/routes";
import { SOURCE_MAX_LENGTH } from "@/lib/import/pages/rules";
import type { PagePlace } from "@/lib/pages";
import {
  cancelImportAction,
  createImportAction,
  startReadingAction,
} from "./actions";
import { prepareSelection, type Selection } from "./selection";
import { uploadAll, type UploadItem } from "./upload";

const NO_ANSWER =
  "Der Server hat nicht geantwortet. Prüfe die Verbindung und versuche es erneut.";

type Job = {
  id: string;
  version: number;
  items: UploadItem[];
  /** Contents that are through. */
  done: number;
};

const count = (n: number) => (n === 1 ? "1 Datei" : `${n} Dateien`);

const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.ceil(bytes / 1024)} KB`
    : `${(bytes / 1024 / 1024).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB`;

export function UploadForm({
  workspaceId,
  place,
  maxFileBytes,
}: {
  workspaceId: string;
  place: PagePlace;
  maxFileBytes: number;
}) {
  const router = useRouter();
  const [selection, setSelection] = useState<Selection | null>(null);
  const [source, setSource] = useState("");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [waiting, setWaiting] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [over, setOver] = useState(false);
  // Whether there is an import that trying again goes on with.
  const [resumable, setResumable] = useState(false);
  // Kept after a failure, so that trying again goes on instead of starting over.
  const job = useRef<Job | null>(null);
  const controller = useRef<AbortController | null>(null);

  const discard = () => {
    const current = job.current;
    job.current = null;
    setResumable(false);
    if (current) {
      void cancelImportAction(current.id, current.version).catch(() => {});
    }
  };

  function choose(files: ArrayLike<File> | null) {
    if (running || !files || files.length === 0) return;
    discard();
    setFailure(null);
    setCancelled(false);
    setProgress(0);
    const next = prepareSelection(Array.from(files), maxFileBytes);
    setSelection(next);
    if (next.ok) setSource(next.source);
  }

  async function start(event: FormEvent) {
    event.preventDefault();
    if (running || !selection?.ok) return;
    const abort = new AbortController();
    controller.current = abort;
    setRunning(true);
    setFailure(null);
    setCancelled(false);
    try {
      if (!job.current) {
        const created = await createImportAction(place, source);
        if (created.status !== "created") return setFailure(created.message);
        const run = Math.random().toString(36).slice(2);
        job.current = {
          id: created.id,
          version: created.version,
          done: 0,
          items: selection.uploads.map((upload, n) => ({
            ...upload,
            key: `ui-import-${Date.now()}-${run}-${n}`,
          })),
        };
        setResumable(true);
      }
      const current = job.current;
      if (abort.signal.aborted) return discard();
      const outcome = await uploadAll(current.id, current.items, {
        signal: abort.signal,
        from: current.done,
        onProgress: (done) => {
          current.done = Math.max(current.done, Math.floor(done));
          setProgress(done);
        },
        onWait: setWaiting,
      });
      if (outcome.status === "aborted") return discard();
      if (outcome.status === "failed") return setFailure(outcome.message);
      const refused = await startReadingAction(current.id, current.version);
      if (refused) return setFailure(refused);
      job.current = null;
      router.push(pageImportPath(workspaceId, place, current.id));
    } catch {
      setFailure(NO_ANSWER);
    } finally {
      setRunning(false);
      setWaiting(0);
    }
  }

  function cancel() {
    controller.current?.abort();
    discard();
    setCancelled(true);
    setFailure(null);
    setProgress(0);
  }

  const drop = {
    onDragOver(event: DragEvent) {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      setOver(true);
    },
    onDragLeave() {
      setOver(false);
    },
    onDrop(event: DragEvent) {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      setOver(false);
      choose(event.dataTransfer.files);
    },
  };

  const total = selection?.ok ? selection.uploads.length : 0;

  return (
    <form
      {...drop}
      onSubmit={start}
      aria-label="Sammlung hochladen"
      className={`rounded-box flex flex-col gap-4 ${over ? "outline-accent bg-active outline-2 outline-offset-4 outline-dashed" : ""}`}
    >
      <label className="flex min-w-0 flex-col gap-1 text-sm">
        <span>Ein ZIP (Markdown oder Seitenarchiv) oder mehrere Dateien</span>
        <input
          type="file"
          multiple
          accept=".zip,.md,.markdown,image/*,*/*"
          disabled={running}
          className={controlClass}
          onChange={(event) => choose(event.target.files)}
        />
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-sm">
        <span>Oder ein ganzer Ordner</span>
        <input
          type="file"
          multiple
          {...{ webkitdirectory: "" }}
          disabled={running}
          className={controlClass}
          onChange={(event) => choose(event.target.files)}
        />
      </label>
      <noscript>
        <Notice tone="error">Zum Hochladen braucht es JavaScript.</Notice>
      </noscript>
      {selection && !selection.ok && (
        <Notice tone="error">{selection.message}</Notice>
      )}
      {selection?.ok && (
        <>
          <p className="text-sm" role="status">
            Gewählt: {selection.archive ? "1 ZIP" : count(total)},{" "}
            {size(selection.bytes)}.
            {selection.left > 0 &&
              ` Versteckte Dateien und Systemdateien bleiben weg: ${selection.left}.`}
          </p>
          <Field
            label="Name der Quelle"
            value={source}
            onChange={(event) => {
              discard();
              setSource(event.target.value);
            }}
            required
            disabled={running}
            maxLength={SOURCE_MAX_LENGTH}
            aria-describedby="source-hint"
          />
          <p id="source-hint" className="text-muted text-sm">
            Lädst du dieselbe Sammlung später mit demselben Namen hoch, wird der
            Import wiederholt: Vorhandene Seiten werden wiedererkannt und nicht
            doppelt angelegt.
            {selection.archive &&
              " Ein Seitenarchiv von Qatlas One bringt seine Kennung selbst mit, der Name zählt dort nicht."}
          </p>
        </>
      )}
      {(running || (failure && progress > 0)) && total > 0 && (
        <label className="flex flex-col gap-1 text-sm">
          <span role="status">
            {waiting > 0
              ? `Kurze Pause von ${waiting} Sekunden, dann geht es weiter. `
              : ""}
            {Math.floor(progress)} von {count(total)} hochgeladen
          </span>
          <progress
            className="accent-accent h-3 w-full"
            value={progress}
            max={total}
          />
        </label>
      )}
      {failure && <Notice tone="error">{failure}</Notice>}
      {cancelled && <Notice>Das Hochladen ist abgebrochen.</Notice>}
      <div className="flex flex-wrap gap-2">
        {selection?.ok && (
          <Button type="submit" look="primary" disabled={running}>
            {running
              ? "Wird hochgeladen…"
              : failure && resumable
                ? "Erneut versuchen"
                : "Hochladen und prüfen"}
          </Button>
        )}
        {(running || (failure && progress > 0)) && (
          <Button onClick={cancel}>Abbrechen</Button>
        )}
      </div>
    </form>
  );
}
