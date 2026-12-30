"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type DragEvent, type FormEvent } from "react";
import { Button } from "@/app/_ui/button";
import { controlClass } from "@/app/_ui/choice";
import { Field, Notice } from "@/app/_ui/form";
import { uploadAll } from "@/app/_ui/page-import/upload";
import { baseImportPath, basePath } from "@/lib/auth/routes";
import { BASE_NAME_MAX_LENGTH } from "@/lib/bases/rules";
import {
  MAX_BASE_FILE_BYTES,
  SOURCE_MAX_LENGTH,
  type BaseImportFormat,
} from "@/lib/import/bases/rules";
import { MAX_INPUT_BYTES } from "@/lib/reader/protocol";
import {
  cancelImportAction,
  createImportAction,
  startReadingAction,
} from "./actions";
import { baseNameIn, detectFormat, isZip, stemOf } from "./detect";

const NO_ANSWER =
  "Der Server hat nicht geantwortet. Prüfe die Verbindung und versuche es erneut.";
/** Larger files are not read in the browser for the name of their base. */
const NAME_READ_BYTES = 4 * 1024 * 1024;

type Chosen = { file: File; format: BaseImportFormat; isArchive: boolean };
type Job = { id: string; version: number; key: string };

const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.ceil(bytes / 1024)} KB`
    : `${(bytes / 1024 / 1024).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB`;

/** `baseId` null: the upload creates the base. `tableId`: a CSV file goes into this table. */
export function UploadForm({
  workspaceId,
  baseId = null,
  tableId,
}: {
  workspaceId: string;
  baseId?: string | null;
  tableId?: string;
}) {
  const router = useRouter();
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [name, setName] = useState("");
  const [source, setSource] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [waiting, setWaiting] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [over, setOver] = useState(false);
  // The base that this form has created, kept so that trying again adds no second one.
  const [made, setMade] = useState<string | null>(null);
  // Kept after a failure, so that trying again goes on instead of starting over.
  const job = useRef<Job | null>(null);
  const [resumable, setResumable] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const picked = useRef(0);

  const discard = () => {
    const current = job.current;
    job.current = null;
    setResumable(false);
    if (current) {
      void cancelImportAction(current.id, current.version).catch(() => {});
    }
  };

  async function choose(files: ArrayLike<File> | null) {
    if (running || !files || files.length === 0) return;
    discard();
    const at = ++picked.current;
    setChosen(null);
    setRefusal(null);
    setFailure(null);
    setCancelled(false);
    setProgress(0);
    if (files.length > 1) return setRefusal("Wähle genau eine Datei.");
    const file = files[0]!;
    const head = await file.slice(0, 1000).text();
    if (at !== picked.current) return;
    const isArchive = isZip(file.name, head);
    const limit = isArchive ? MAX_INPUT_BYTES : MAX_BASE_FILE_BYTES;
    if (file.size > limit) {
      return setRefusal(
        `Die Datei ist größer als ${size(limit)}. Teile sie in mehrere Importe.`,
      );
    }
    const format = detectFormat(file.name, head);
    if (tableId && format !== "csv") {
      return setRefusal(
        "In eine Tabelle lässt sich nur eine CSV-Datei importieren.",
      );
    }
    const named =
      format === "qatlas-one-base" && !isArchive && file.size <= NAME_READ_BYTES
        ? baseNameIn(await file.text())
        : null;
    if (at !== picked.current) return;
    setChosen({ file, format, isArchive });
    setSource(stemOf(file.name).slice(0, SOURCE_MAX_LENGTH));
    setName((named ?? stemOf(file.name)).slice(0, BASE_NAME_MAX_LENGTH));
  }

  async function start(event: FormEvent) {
    event.preventDefault();
    if (running || !chosen) return;
    const abort = new AbortController();
    controller.current = abort;
    setRunning(true);
    setFailure(null);
    setCancelled(false);
    try {
      let target = baseId ?? made;
      if (!job.current) {
        const created = await createImportAction({
          workspaceId,
          baseId: target,
          name,
          format: chosen.format,
          source,
        });
        if (baseId === null) setMade(created.baseId);
        if (created.status !== "created") return setFailure(created.message);
        target = created.baseId;
        job.current = {
          id: created.id,
          version: created.version,
          key: `ui-base-import-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        };
        setResumable(true);
      }
      const current = job.current;
      if (abort.signal.aborted) return discard();
      const outcome = await uploadAll(
        current.id,
        [{ file: chosen.file, path: null, key: current.key }],
        {
          signal: abort.signal,
          onProgress: setProgress,
          onWait: setWaiting,
          urlOf: () => `/api/v1/base-imports/${current.id}/content`,
        },
      );
      if (outcome.status === "aborted") return discard();
      if (outcome.status === "failed") return setFailure(outcome.message);
      const refused = await startReadingAction(current.id, current.version);
      if (refused) return setFailure(refused);
      job.current = null;
      router.push(baseImportPath(workspaceId, target!, current.id, tableId));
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
      void choose(event.dataTransfer.files);
    },
  };
  const percent = Math.floor(progress * 100);

  return (
    <form
      {...drop}
      onSubmit={start}
      aria-label="Datei hochladen"
      className={`rounded-box flex flex-col gap-4 ${over ? "outline-accent bg-active outline-2 outline-offset-4 outline-dashed" : ""}`}
    >
      <label className="flex min-w-0 flex-col gap-1 text-sm">
        <span>
          {tableId
            ? "CSV-Datei"
            : "CSV-Datei, Base im Format qatlas-one-base (JSON) oder Archiv einer Base (ZIP)"}
        </span>
        <input
          type="file"
          accept={tableId ? ".csv,.tsv" : ".zip,.json,.csv,.tsv"}
          disabled={running}
          className={controlClass}
          onChange={(event) => void choose(event.target.files)}
        />
      </label>
      <noscript>
        <Notice tone="error">Zum Hochladen braucht es JavaScript.</Notice>
      </noscript>
      {refusal && <Notice tone="error">{refusal}</Notice>}
      {chosen && (
        <>
          <p className="text-sm wrap-anywhere" role="status">
            Gewählt: {chosen.file.name}, {size(chosen.file.size)},{" "}
            {chosen.isArchive
              ? "Archiv einer Base aus Qatlas One"
              : chosen.format === "csv"
                ? "CSV"
                : "Base im Format qatlas-one-base"}
            .
          </p>
          {baseId === null && !made && (
            <Field
              label="Name der neuen Base"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              disabled={running}
              maxLength={BASE_NAME_MAX_LENGTH}
            />
          )}
          {chosen.format === "csv" && (
            <>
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
                Lädst du später unter demselben Namen wieder hoch, werden
                vorhandene Einträge erkannt und nicht doppelt angelegt.
              </p>
            </>
          )}
        </>
      )}
      {(running || (failure && progress > 0)) && (
        <label className="flex flex-col gap-1 text-sm">
          <span role="status">
            {waiting > 0
              ? `Kurze Pause von ${waiting} Sekunden, dann geht es weiter. `
              : ""}
            {percent} Prozent hochgeladen
          </span>
          <progress
            className="accent-accent h-3 w-full"
            value={progress}
            max={1}
          />
        </label>
      )}
      {failure && <Notice tone="error">{failure}</Notice>}
      {cancelled && <Notice>Das Hochladen ist abgebrochen.</Notice>}
      {made && !running && (failure || cancelled) && (
        <Link
          href={basePath(workspaceId, made)}
          className="min-h-target flex items-center self-start text-sm underline"
        >
          Die neue Base ist schon angelegt. Zur Base
        </Link>
      )}
      <div className="flex flex-wrap gap-2">
        {chosen && (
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
