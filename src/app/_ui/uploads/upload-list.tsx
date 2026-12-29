import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { removeUpload, retryUpload, type Upload } from "./uploads";

/** How much of a file is sent, from 0 to 1. */
export const UploadProgress = ({
  name,
  value,
}: {
  name: string;
  value: number;
}) => (
  <div className="flex items-center gap-2">
    <progress
      aria-label={`Upload von „${name}“`}
      max={1}
      value={value}
      className="bg-active [&::-moz-progress-bar]:bg-accent [&::-webkit-progress-value]:bg-accent h-2 min-w-0 flex-1 appearance-none overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-transparent"
    />
    <span className="text-muted tabular-nums">
      {value < 1 ? `${Math.floor(value * 100)} %` : "Wird gespeichert"}
    </span>
  </div>
);

/** Progress, cancelling and sending again for the uploads of one scope. */
export function UploadList({
  scope,
  uploads,
  settled,
}: {
  scope: string;
  uploads: readonly Upload[];
  /** After a repeated upload succeeded, and without it after cancelling a running one. */
  settled: (upload?: Upload) => void;
}) {
  if (uploads.length === 0) return null;
  return (
    <ul aria-label="Uploads" className="flex flex-col gap-2">
      {uploads.map((entry) => (
        <li
          key={entry.key}
          className="border-line rounded-box flex flex-col gap-2 border p-3 text-sm"
        >
          <span className="break-all">{entry.name}</span>
          {entry.status === "failed" ? (
            <Notice tone="error">{entry.message}</Notice>
          ) : (
            <UploadProgress name={entry.name} value={entry.progress} />
          )}
          <div className="flex flex-wrap gap-2">
            {entry.retryable && entry.status === "failed" && (
              <Button
                onClick={() => retryUpload(scope, entry.url, entry, settled)}
              >
                Erneut senden
              </Button>
            )}
            {entry.status !== "done" && (
              <Button
                look="quiet"
                aria-label={`${entry.status === "failed" ? "Verwerfen" : "Abbrechen"}: „${entry.name}“`}
                onClick={() => {
                  removeUpload(scope, entry.key);
                  // The content may have arrived already.
                  if (entry.status === "running") settled();
                }}
              >
                {entry.status === "failed" ? "Verwerfen" : "Abbrechen"}
              </Button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
